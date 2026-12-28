// server.ts
import express from "express";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

// cloudflare/customProvider.ts
var ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,40}_(API_KEY|KEY|TOKEN)$/;
var BLOCKED_ENV_PREFIXES = [
  "FIREBASE_",
  "PRIVATE_",
  "AWS_",
  "JWT_",
  "SESSION_",
  "ADMIN_",
  "DB_",
  "DATABASE_",
  "CLOUDFLARE_",
  "OAUTH_",
  "SMTP_",
  "STRIPE_",
  "GOOGLE_APPLICATION_"
];
function isValidSecretEnvName(raw) {
  const name = String(raw || "").trim().toUpperCase();
  if (!ENV_KEY_PATTERN.test(name)) return "";
  if (BLOCKED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) return "";
  return name;
}
function isSafeProviderUrl(rawUrl, allowLocalhost = false) {
  try {
    const parsed = new URL(rawUrl);
    const proto = parsed.protocol;
    const host = parsed.hostname.toLowerCase();
    if (host === "metadata.google.internal" || host.endsWith(".internal")) return false;
    if (host.startsWith("169.254.")) return false;
    const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
    if (isLocal) return allowLocalhost && (proto === "http:" || proto === "https:");
    if (proto !== "https:") return false;
    if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 32768;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
async function fetchWithTimeout(url, init, timeoutMs = 2e4) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(`Timeout setelah ${Math.round(timeoutMs / 1e3)} detik menunggu respons dari provider.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
function buildProviderEndpoint(baseUrl, endpointPath) {
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
  const cleanPath = String(endpointPath || "").trim();
  if (!cleanPath) return cleanBase;
  return `${cleanBase}${cleanPath.startsWith("/") ? "" : "/"}${cleanPath}`;
}
function getSecretsStatus(env, extraNames = []) {
  const names = /* @__PURE__ */ new Set(["GEMINI_API_KEY", "KENARI_API_KEY", "OPENROUTER_API_KEY", "OPENAI_API_KEY", "GROQ_API_KEY"]);
  for (const n of extraNames) {
    const valid = isValidSecretEnvName(n);
    if (valid) names.add(valid);
  }
  const out = {};
  for (const name of names) {
    out[name] = Boolean(env[name] && String(env[name]).trim().length > 0);
  }
  return out;
}
function resolveProviderAuthToken(apiKey, secretEnvName, env) {
  const directKey = String(apiKey || "").trim();
  if (directKey) {
    return { ok: true, token: directKey };
  }
  if (secretEnvName) {
    const safeName = isValidSecretEnvName(secretEnvName);
    if (!safeName) {
      return {
        ok: false,
        status: 400,
        error: "API Key belum diisi di Pengaturan AI Provider."
      };
    }
    const envToken = env[safeName];
    if (!envToken || !String(envToken).trim()) {
      return {
        ok: false,
        status: 400,
        error: `API Key belum diisi di Pengaturan AI Provider (dan secret server ${safeName} belum dikonfigurasi).`
      };
    }
    return { ok: true, token: String(envToken).trim() };
  }
  return { ok: true, token: "" };
}
async function proxyCustomTextCompletion(params, env, allowLocalhost = false) {
  const fullUrl = buildProviderEndpoint(params.baseUrl, params.endpointPath || "/chat/completions");
  if (!isSafeProviderUrl(fullUrl, allowLocalhost)) {
    return {
      status: 400,
      body: { error: "URL provider tidak valid. Gunakan HTTPS publik (atau localhost hanya di mode lokal)." }
    };
  }
  const model = String(params.model || "").trim();
  if (!model) {
    return { status: 400, body: { error: "Nama model provider wajib diisi." } };
  }
  const headers = {
    "Content-Type": "application/json"
  };
  const authResolved = resolveProviderAuthToken(params.apiKey, params.secretEnvName, env);
  if (!authResolved.ok) {
    return { status: authResolved.status, body: { error: authResolved.error } };
  }
  if (authResolved.token) {
    const headerKey = String(params.authHeader || "Authorization").trim() || "Authorization";
    const prefix = params.authPrefix === void 0 ? "Bearer " : String(params.authPrefix);
    headers[headerKey] = `${prefix}${authResolved.token}`;
  }
  const payload = {
    model,
    messages: [
      { role: "system", content: params.systemInstruction },
      { role: "user", content: params.userPrompt }
    ],
    temperature: typeof params.temperature === "number" ? params.temperature : 0.6,
    ...params.extraBody && typeof params.extraBody === "object" ? params.extraBody : {}
  };
  let upstream;
  try {
    upstream = await fetchWithTimeout(fullUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    }, 3e4);
  } catch (err) {
    return {
      status: /Timeout/i.test(err?.message || "") ? 504 : 502,
      body: { error: `Gagal menghubungi provider (${fullUrl}): ${err?.message || "Network/DNS error"}` }
    };
  }
  const rawText = await upstream.text();
  if (!upstream.ok) {
    const outStatus = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
    const isCfDns = upstream.status === 530 || /error code:\s*(1016|1033)/i.test(rawText);
    const errMsg = isCfDns ? `Provider upstream tidak dapat dijangkau (530 / Origin DNS Error) di ${fullUrl}. Periksa kembali Base URL provider Anda.` : `Provider error (${upstream.status}): ${rawText.slice(0, 320)}`;
    return {
      status: outStatus,
      body: { error: errMsg }
    };
  }
  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    return { status: 502, body: { error: "Respons provider bukan JSON valid." } };
  }
  const content = data?.choices?.[0]?.message?.content ?? data?.output_text ?? data?.candidates?.[0]?.content?.parts?.[0]?.text ?? data?.content ?? "";
  return { status: 200, body: { text: typeof content === "string" ? content : JSON.stringify(content), rawModel: model } };
}
async function proxyCustomTextStream(params, env, allowLocalhost, emit) {
  const startedAt = Date.now();
  const fullUrl = buildProviderEndpoint(params.baseUrl, params.endpointPath || "/chat/completions");
  if (!isSafeProviderUrl(fullUrl, allowLocalhost)) {
    throw new Error("URL provider tidak valid. Gunakan HTTPS publik (atau localhost hanya di mode lokal).");
  }
  const model = String(params.model || "").trim();
  if (!model) {
    throw new Error("Nama model provider wajib diisi.");
  }
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json"
  };
  const authResolved = resolveProviderAuthToken(params.apiKey, params.secretEnvName, env);
  if (!authResolved.ok) {
    throw new Error(authResolved.error);
  }
  if (authResolved.token) {
    const headerKey = String(params.authHeader || "Authorization").trim() || "Authorization";
    const prefix = params.authPrefix === void 0 ? "Bearer " : String(params.authPrefix);
    headers[headerKey] = `${prefix}${authResolved.token}`;
  }
  const payload = {
    model,
    messages: [
      { role: "system", content: params.systemInstruction },
      { role: "user", content: params.userPrompt }
    ],
    temperature: typeof params.temperature === "number" ? params.temperature : 0.6,
    ...params.extraBody && typeof params.extraBody === "object" ? params.extraBody : {},
    stream: true
  };
  emit("status", {
    stage: "connect",
    message: `Menghubungi ${model} (${fullUrl})...`,
    elapsedMs: Date.now() - startedAt
  });
  let upstream;
  try {
    upstream = await fetchWithTimeout(
      fullUrl,
      {
        method: "POST",
        headers,
        body: JSON.stringify(payload)
      },
      6e4
    );
  } catch (err) {
    throw new Error(`Gagal menghubungi provider (${fullUrl}): ${err?.message || "Network/DNS error"}`);
  }
  if (!upstream.ok) {
    const rawText = await upstream.text().catch(() => "");
    const isCfDns = upstream.status === 530 || /error code:\s*(1016|1033)/i.test(rawText);
    const errMsg = isCfDns ? `Provider upstream tidak dapat dijangkau (530 / Origin DNS Error) di ${fullUrl}. Periksa kembali Base URL provider Anda.` : `Provider error (${upstream.status}): ${rawText.slice(0, 320)}`;
    throw new Error(errMsg);
  }
  const contentType = (upstream.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/event-stream") || !upstream.body) {
    const rawText = await upstream.text();
    let content = "";
    try {
      const data = JSON.parse(rawText);
      const extracted = data?.choices?.[0]?.message?.content ?? data?.output_text ?? data?.candidates?.[0]?.content?.parts?.[0]?.text ?? data?.content ?? "";
      content = typeof extracted === "string" ? extracted : JSON.stringify(extracted);
    } catch {
      throw new Error("Respons provider bukan JSON/SSE valid.");
    }
    emit("status", {
      stage: "fallback",
      message: "Provider mengembalikan respons JSON penuh (non-stream).",
      elapsedMs: Date.now() - startedAt
    });
    if (content) {
      emit("delta", {
        text: content,
        chars: content.length,
        chunks: 1,
        elapsedMs: Date.now() - startedAt
      });
    }
    return { rawText: content, chunks: content ? 1 : 0, elapsedMs: Date.now() - startedAt, streamed: false };
  }
  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";
  let chunks = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith("data:")) continue;
      const payloadStr = trimmed.slice(5).trim();
      if (!payloadStr || payloadStr === "[DONE]") continue;
      try {
        const evt = JSON.parse(payloadStr);
        const piece = evt?.choices?.[0]?.delta?.content ?? evt?.choices?.[0]?.message?.content ?? evt?.delta?.text ?? evt?.candidates?.[0]?.content?.parts?.[0]?.text ?? evt?.output_text ?? "";
        if (piece && typeof piece === "string") {
          if (chunks === 0) {
            emit("status", {
              stage: "streaming",
              message: `Menerima stream token pertama dari ${model}...`,
              elapsedMs: Date.now() - startedAt
            });
          }
          fullText += piece;
          chunks += 1;
          emit("delta", {
            text: piece,
            chars: fullText.length,
            chunks,
            elapsedMs: Date.now() - startedAt
          });
        }
      } catch {
      }
    }
  }
  return { rawText: fullText, chunks, elapsedMs: Date.now() - startedAt, streamed: true };
}
async function proxyCustomTts(params, env, allowLocalhost = false) {
  const fullUrl = buildProviderEndpoint(params.baseUrl, params.endpointPath || "/audio/speech");
  if (!isSafeProviderUrl(fullUrl, allowLocalhost)) {
    return {
      status: 400,
      body: { error: "URL provider TTS tidak valid. Gunakan HTTPS publik (atau localhost hanya di mode lokal)." }
    };
  }
  const text = String(params.text || "").trim().slice(0, 1200);
  if (!text) {
    return { status: 400, body: { error: "Teks TTS tidak boleh kosong." } };
  }
  const headers = {
    "Content-Type": "application/json"
  };
  const authResolved = resolveProviderAuthToken(params.apiKey, params.secretEnvName, env);
  if (!authResolved.ok) {
    return { status: authResolved.status, body: { error: authResolved.error } };
  }
  if (authResolved.token) {
    const headerKey = String(params.authHeader || "Authorization").trim() || "Authorization";
    const prefix = params.authPrefix === void 0 ? "Bearer " : String(params.authPrefix);
    headers[headerKey] = `${prefix}${authResolved.token}`;
  }
  const modelStr = String(params.model || "").trim();
  const inferredDefaultFormat = /gemini.*tts/i.test(modelStr) ? "wav" : "mp3";
  let chosenFormat = String(params.responseFormat || inferredDefaultFormat).trim().toLowerCase() || inferredDefaultFormat;
  const formatMimeMap = {
    wav: "audio/wav",
    mp3: "audio/mpeg",
    mpeg: "audio/mpeg",
    opus: "audio/opus",
    ogg: "audio/ogg",
    flac: "audio/flac",
    aac: "audio/aac",
    pcm: "audio/L16;rate=24000;channels=1"
  };
  const sendTtsRequest = async (fmt) => {
    const payload = {
      input: text,
      ...modelStr ? { model: modelStr } : {},
      ...params.voice ? { voice: String(params.voice).trim() } : {},
      response_format: fmt,
      ...typeof params.speed === "number" ? { speed: Math.max(0.5, Math.min(2, params.speed)) } : {},
      ...params.extraBody && typeof params.extraBody === "object" ? params.extraBody : {}
    };
    return fetchWithTimeout(fullUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    }, 2e4);
  };
  let upstream;
  try {
    upstream = await sendTtsRequest(chosenFormat);
  } catch (err) {
    return {
      status: 502,
      body: { error: `Gagal menghubungi provider TTS (${fullUrl}): ${err?.message || "Network/DNS error"}` }
    };
  }
  if (!upstream.ok) {
    const errText = await upstream.text();
    if (upstream.status === 400 && /response_format/i.test(errText)) {
      const match = errText.match(/choose one of:\s*([a-z0-9,\s]+)/i);
      const allowed = match ? match[1].split(",").map((s) => s.trim().toLowerCase()).filter((s) => Boolean(formatMimeMap[s])) : [];
      const fallbackFmt = allowed[0] || (chosenFormat !== "wav" ? "wav" : "");
      if (fallbackFmt && fallbackFmt !== chosenFormat) {
        chosenFormat = fallbackFmt;
        try {
          upstream = await sendTtsRequest(chosenFormat);
        } catch (err) {
          return {
            status: 502,
            body: { error: `Gagal menghubungi provider TTS (${fullUrl}): ${err?.message || "Network/DNS error"}` }
          };
        }
      } else {
        return {
          status: 400,
          body: { error: `Provider TTS error (400): ${errText.slice(0, 320)}` }
        };
      }
    } else {
      const outStatus = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
      const isCfDns = upstream.status === 530 || /error code:\s*(1016|1033)/i.test(errText);
      const errMsg = isCfDns ? `Provider TTS tidak dapat dijangkau (530 / Origin DNS Error) di ${fullUrl}. Periksa kembali Base URL provider Anda.` : `Provider TTS error (${upstream.status}): ${errText.slice(0, 320)}`;
      return {
        status: outStatus,
        body: { error: errMsg }
      };
    }
  }
  if (!upstream.ok) {
    const retryErrText = await upstream.text();
    const outStatus = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
    return {
      status: outStatus,
      body: { error: `Provider TTS error (${upstream.status}): ${retryErrText.slice(0, 320)}` }
    };
  }
  const fallbackMime = formatMimeMap[chosenFormat] || "audio/wav";
  const rawCt = (upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const contentType = rawCt && rawCt !== "application/octet-stream" ? rawCt : fallbackMime;
  if (contentType.includes("application/json")) {
    const json = await upstream.json();
    let audioBase64 = String(json?.audio || json?.data || json?.audio_base64 || "").trim();
    if (!audioBase64) {
      return { status: 502, body: { error: "Respons JSON provider TTS tidak berisi data audio base64." } };
    }
    let resolvedMime = String(json?.mimeType || json?.mime_type || fallbackMime).trim();
    const dataUriMatch = audioBase64.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUriMatch) {
      resolvedMime = dataUriMatch[1].trim() || resolvedMime;
      audioBase64 = dataUriMatch[2].trim();
    }
    return {
      status: 200,
      body: {
        audio: audioBase64,
        mimeType: resolvedMime || fallbackMime,
        voice: params.voice || "",
        model: modelStr || "custom-tts",
        responseFormat: chosenFormat
      }
    };
  }
  const buffer = await upstream.arrayBuffer();
  if (!buffer || buffer.byteLength === 0) {
    return { status: 502, body: { error: `Provider TTS mengembalikan audio kosong (${chosenFormat}).` } };
  }
  return {
    status: 200,
    body: {
      audio: arrayBufferToBase64(buffer),
      mimeType: contentType,
      voice: params.voice || "",
      model: modelStr || "custom-tts",
      responseFormat: chosenFormat
    }
  };
}

// cloudflare/geminiShared.ts
import { GoogleGenAI } from "@google/genai";
var ALLOWED_TEXT_MODELS = /* @__PURE__ */ new Set([
  "gemini-helium",
  "gemini-3.5-flash-lite",
  "gemini-4-hydrogen",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite",
  "gemini-2.5-pro",
  "gemini-2.0-flash"
]);
var ALLOWED_TTS_VOICES = /* @__PURE__ */ new Set(["Kore", "Puck", "Charon", "Fenrir", "Zephyr"]);
function resolveTextModel(raw) {
  const name = String(raw || "").trim();
  if (ALLOWED_TEXT_MODELS.has(name)) return name;
  if (/^gemini-[a-z0-9._-]+$/i.test(name)) return name;
  return "gemini-helium";
}
function resolveTtsVoice(raw) {
  const voice = String(raw || "").trim();
  return ALLOWED_TTS_VOICES.has(voice) ? voice : "Kore";
}
function resolveGeminiApiKey(userApiKey, envApiKey) {
  const userKey = String(userApiKey || "").trim();
  if (userKey) return userKey;
  return String(envApiKey || "").trim();
}
function createGeminiClients(apiKey) {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
  const audioAi = new GoogleGenAI({
    apiKey,
    apiVersion: "v1beta",
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
  return { ai, audioAi };
}
async function runGeminiJsonInteraction(apiKey, opts) {
  const { ai } = createGeminiClients(apiKey);
  const model = resolveTextModel(opts.model);
  try {
    const interaction = await ai.interactions.create({
      model,
      system_instruction: opts.systemInstruction,
      input: opts.input,
      response_format: {
        type: "text",
        mime_type: "application/json"
      },
      generation_config: {
        thinking_level: opts.thinkingLevel || "low"
      },
      store: false
    });
    const raw = extractJsonText(interaction.output_text);
    return JSON.parse(raw);
  } catch (interactionErr) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: opts.input,
        config: {
          systemInstruction: opts.systemInstruction,
          responseMimeType: "application/json"
        }
      });
      const raw = extractJsonText(response.text);
      return JSON.parse(raw);
    } catch {
      throw interactionErr;
    }
  }
}
function sseHeaders() {
  return {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  };
}
function formatSseEvent(event, data) {
  return `event: ${event}
data: ${JSON.stringify(data)}

`;
}
async function runGeminiJsonStreamInteraction(apiKey, opts, emit) {
  const startedAt = Date.now();
  const { ai } = createGeminiClients(apiKey);
  const model = resolveTextModel(opts.model);
  let fullText = "";
  let chunks = 0;
  emit("status", {
    stage: "connect",
    message: `Menghubungi Gemini (${model}) dalam mode streaming...`,
    elapsedMs: Date.now() - startedAt
  });
  try {
    const stream = await ai.interactions.create({
      model,
      system_instruction: opts.systemInstruction,
      input: opts.input,
      response_format: {
        type: "text",
        mime_type: "application/json"
      },
      generation_config: {
        thinking_level: opts.thinkingLevel || "low"
      },
      stream: true,
      store: false
    });
    for await (const event of stream) {
      if (event?.event_type === "step.delta" && event?.delta?.type === "text" && event.delta.text) {
        const piece = String(event.delta.text);
        if (chunks === 0) {
          emit("status", {
            stage: "streaming",
            message: "Menerima stream token pertama dari Gemini...",
            elapsedMs: Date.now() - startedAt
          });
        }
        fullText += piece;
        chunks += 1;
        emit("delta", {
          text: piece,
          chars: fullText.length,
          chunks,
          elapsedMs: Date.now() - startedAt
        });
      }
    }
  } catch (interactionErr) {
    if (fullText.length > 0) throw interactionErr;
    emit("status", {
      stage: "fallback",
      message: "Beralih ke stream generateContent Gemini...",
      elapsedMs: Date.now() - startedAt
    });
    const streamRes = await ai.models.generateContentStream({
      model,
      contents: opts.input,
      config: {
        systemInstruction: opts.systemInstruction,
        responseMimeType: "application/json"
      }
    });
    for await (const chunk of streamRes) {
      const piece = typeof chunk?.text === "string" ? chunk.text : "";
      if (!piece) continue;
      if (chunks === 0) {
        emit("status", {
          stage: "streaming",
          message: "Menerima stream token pertama dari Gemini...",
          elapsedMs: Date.now() - startedAt
        });
      }
      fullText += piece;
      chunks += 1;
      emit("delta", {
        text: piece,
        chars: fullText.length,
        chunks,
        elapsedMs: Date.now() - startedAt
      });
    }
  }
  emit("status", {
    stage: "parse",
    message: `Memvalidasi JSON (${fullText.length} karakter, ${chunks} chunk)...`,
    elapsedMs: Date.now() - startedAt
  });
  const parsed = JSON.parse(extractJsonText(fullText));
  return {
    parsed,
    rawText: fullText,
    chunks,
    elapsedMs: Date.now() - startedAt
  };
}
async function runGeminiTtsInteraction(apiKey, opts) {
  const clippedText = String(opts.text || "").trim().slice(0, 1200);
  const voice = resolveTtsVoice(opts.voice);
  const rawLang = String(opts.language || "id-ID").trim();
  const language = rawLang.startsWith("en") ? "en-US" : "id-ID";
  const style = String(opts.style || "").trim() || (language === "id-ID" ? "Ramah, jelas, antusias, seperti instruktur panduan aplikasi" : "Friendly, clear, articulate product guide");
  const { audioAi } = createGeminiClients(apiKey);
  const interaction = await audioAi.interactions.create({
    model: "gemini-3.8-flash-lite-tts",
    input: [
      {
        type: "text",
        text: clippedText,
        annotations: [
          {
            type: "speech_metadata",
            style
          }
        ]
      }
    ],
    response_format: { type: "audio" },
    generation_config: {
      speech_config: [
        {
          language,
          voice
        }
      ]
    },
    store: false
  });
  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error("Respons audio Gemini kosong.");
  }
  return {
    audio: audio.data,
    mimeType: audio.mime_type || "audio/wav",
    voice,
    model: "gemini-3.8-flash-lite-tts"
  };
}
function extractJsonText(raw) {
  if (!raw) return "{}";
  let text = raw.trim();
  if (text.startsWith("```")) {
    text = text.replace(/^```(?:json|javascript|js)?\s*/i, "").replace(/\s*```$/, "").trim();
  }
  const firstBrace = text.indexOf("{");
  const lastBrace = text.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}
function buildTourPromptAddendum(includeTour, language, kind) {
  if (!includeTour) {
    return kind === "flow" ? '\nAuto-Tour: disabled. You may return an empty "tourSteps": [].' : '\nAuto-Tour: disabled. Omit the "tour" field.';
  }
  const langLabel = language === "id" ? "Indonesian" : "English";
  if (kind === "component") {
    return `
Auto-Tour: ENABLED (language: ${langLabel}).
You MUST also include a "tour" object on the primary component (and in the top-level JSON if helpful) that clearly guides the user step-by-step:
"tour": {
  "title": "Short title",
  "language": "${language === "id" ? "id-ID" : "en-US"}",
  "description": "What this guide teaches",
  "steps": [
    { "title": "Step title", "narration": "Clear 1-2 sentence explanation explicitly mentioning port badges like I1, O1, buttons, and the Settings modal if present.", "action": "spotlight" }
  ]
}
Include 3-5 concise steps covering: (1) purpose of the component, (2) exact role of EVERY port badge (I1, I2, O1, O2, etc.), (3) how to click/trigger or open the Settings modal, and (4) expected output flow.`;
  }
  return `
Auto-Tour: ENABLED (language: ${langLabel}).
You MUST generate 3-6 rich, natural "tourSteps" explaining the flow end-to-end, referencing exact nodeIds AND port badge labels (e.g. "sambungkan O1 ke I1") so the user understands how data flows across every node and how to test/configure each component (including any settings modal).`;
}
var COMPONENT_SYSTEM_INSTRUCTION = `You are the Lead Component Architect for 'AQULAS' (Qulas Flow Studio), a flow-based low-code visual engine.
YOUR GOAL: Generate a STRICT JSON Object containing an ARRAY of polished, interactive, clickable Component Objects and an EXAMPLE usage flow.

### 1. OUTPUT FORMAT (STRICT JSON ONLY)
- Return ONLY raw valid JSON.
- Start immediately with { and end with }.
- Do NOT use Markdown code fences (\`\`\`).
- Do NOT add explanations or text before/after the JSON.
- Every script handler MUST be a valid JavaScript function string (e.g. "function(data, scope, portId) { ... }"), NOT a raw JS arrow function literal.

Schema:
{
  "components": [
    {
      "name": "ComponentName",
      "description": "Concise functional description",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\">...</svg>",
      "style": "",
      "state": { "value": 0 },
      "ports": [
        { "x": -6, "y": 46, "type": "in", "portId": "port-in", "label": "I1", "description": "Incoming data", "className": "bg-orange-500" },
        { "x": 170, "y": 46, "type": "out", "portId": "port-out", "label": "O1", "description": "Processed output", "className": "bg-teal-500" }
      ],
      "template": "<div class=\\"w-44 ...\\">...</div>",
      "script": {
        "main": "function(data, scope, portId) { ... }",
        "openSettings": "function(el) { ... }"
      },
      "tour": {
        "title": "Panduan Singkat",
        "language": "id-ID",
        "description": "Menjelaskan fungsi komponen dan pin",
        "steps": [
          { "title": "Kenalan", "narration": "...", "action": "spotlight" }
        ]
      }
    }
  ],
  "example": {
    "title": "Example Usage",
    "description": "Demonstrates the component logic clearly",
    "flow": [
      { "id": "demo-1", "type": "ComponentName", "position": { "x": 100, "y": 100 }, "state": { "value": 0 } },
      { "id": "demo-2", "type": "debug-component", "position": { "x": 380, "y": 100 }, "state": {} }
    ],
    "connections": [
      { "source": { "nodeId": "demo-1", "portId": "port-out" }, "target": { "nodeId": "demo-2", "portId": "port-0" } }
    ]
  }
}

### 2. ARCHITECTURE RULES (CRITICAL)

**RULE 0: MANDATORY PRE-CODE RESEARCH & ANATOMY BLUEPRINT (THINK LIKE AN INDUSTRIAL & PRODUCT DESIGNER)**
- **NEVER generate a bare, cramped, generic box!** Before emitting JSON, mentally research the real-world physical/digital object the user requested and design EVERY authentic signature control, display, visual layer, property, and state inside that single cohesive component:
  - **MP3 / Music / Audio Player**: craft a gorgeous flagship media deck (\`w-72\` or \`w-80\`, rich multi-stop translucent gradient chassis with ambient glow orbs!) containing:
    1. **Scrolling marquee display** (glossy dark/translucent recessed screen with CSS \`@keyframes\` marquee scrolling long track title & artist + glowing status badge + elapsed/total \`tabular-nums\` timestamps).
    2. **Animated multi-bar equalizer** (8\u201312 distinct gradient bars that pulse dynamically at staggered rhythms when playing and rest smoothly when paused, plus clickable EQ preset cycle: Flat / Bass / Vocal / Club!).
    3. **Interactive rotary volume knob** (tactile SVG dial with glowing progress arc + rotating indicator notch that responds to click/preset/+/- or integrated range control, live \`%\` readout, and Mute toggle!).
    4. **Interactive seek / progress bar** (clickable/draggable gradient scrub bar updating playback time & emitting progress!).
    5. **Full transport controls** (Shuffle, Prev, hero glowing Play/Pause button, Next, Repeat).
    6. **Interactive Playlist section** (scrollable/toggleable tracklist with clickable rows, active-track animated indicator, track durations, AND optional Web Audio API soft synth preview/real \`<audio>\` URL support plus clean modal to manage/add tracks!).
  - **Cute / Kawaii / Pastel / Imut / Lucu Calculator or Widget**: \`overflow-visible\` rounded bubbly silhouette with **protruding curved SVG/CSS ornaments** (cat/bear/bunny ears, pastel ribbon bow, scalloped cloud canopy, floating sparkles/hearts, blush cheeks), glossy curved inset screen with specular shine & reactive mascot expression, squishy 3D pastel candy keys, real precedent-aware parser!
  - **Audio Mixer / Synth / Equalizer Console**: matte translucent chassis, **rotary SVG knobs** (Gain/Pan/Tone/Reverb), glowing vertical faders, stereo VU level meters, illuminated mute/solo LED buttons!
  - **Weather / Thermostat / Telemetry / Dashboard**: layered gradient glass card, circular SVG dial/arc gauge, animated weather/status SVG illustration, hourly mini-bars, unit toggle (\`\xB0C/\xB0F\`), crisp secondary metric chips!
  - **Timer / Pomodoro / Clock / Stopwatch**: circular SVG progress ring, mode tabs (Focus/Break/Long), lap/preset chips, ambient gradient mood shift per state, audio/visual completion pulse!
  - **Any other requested component**: decompose it like a pro \u2014 (a) **Identity & live status header**, (b) **Hero interactive display/visualization**, (c) **Authentic primary controls** (knobs, sliders, pads, tabs, dials, switches), (d) **Secondary management sub-panel** (list/queue/history/presets/toggle drawer), (e) **Clean state & property management** so zero buttons are ever decorative or dead!

**RULE A: EXPRESSIVE SILHOUETTES, GRADIENT & OPACITY LAYERING, MICRO-ANIMATIONS**
- **Gradient & Opacity Depth (NEVER flat solid boxes!)**:
  - Build a rich **3-layer surface hierarchy**: (1) vibrant multi-stop outer gradient chassis (\`bg-gradient-to-br from-indigo-950/95 via-slate-900/90 to-fuchsia-950/90\` or warm pastel \`from-pink-100/95 via-rose-50/95 to-amber-50/95\`), (2) soft **ambient glow orbs** inside a clipped inner backdrop layer (\`absolute inset-0 rounded-[...] overflow-hidden pointer-events-none\`) while keeping the **outer wrapper \`overflow-visible\`** so ornaments & ports never clip!, and (3) **translucent frosted inner panels** (\`bg-white/10 backdrop-blur-md border border-white/15\` or pastel \`bg-white/65 backdrop-blur-sm border-pink-200/80\`) with subtle specular top highlights (\`shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]\`).
  - Match typography, icons, contrast, and accent glow to the prompt's theme (Cute/Kawaii, Cyberpunk/Neon, Glass/iOS, Retro Hi-Fi/Cassette, Hardware/Anodized, Organic/Cozy, Comic/Brutalist).
  - Support light & dark mode harmoniously with razor-sharp text legibility (\`tabular-nums\` for all timers, percentages, frequencies, and readouts).
- **Custom Scoped Animations (\`style\`)**: write genuine CSS \`@keyframes\` in \`style\` using unique component-prefixed class names (e.g., \`.mp3x-marquee\`, \`.mp3x-eq-bar\`, \`.mp3x-spin\`, \`.kcalc-ear-wiggle\`, \`.kcalc-pop\`) \u2014 smooth marquee scrolling, staggered equalizer bounce, glowing play pulse, vinyl/disc spin, gentle float/wiggle ornaments, and reactive arrival/emit flash!
- **ANTI-COPY RULE**: Do **NOT** copy the visual layout, colors, cramped \`w-44\` size, or \`\u2699 openSettings\` button from the Golden Example! The Golden Example ONLY shows AQULAS technical wiring. Design every silhouette, dimension, control, ornament, palette, opacity layer, and animation 100% from scratch!
- **Property & Management Modal (clean secondary management)**:
  - Do NOT clutter simple self-contained widgets (dice, simple toggle, basic button) with an unnecessary \`\u2699\` button.
  - DO add a clean management trigger (e.g. \`+ Track\` / \`Playlist\` / \`\u2699\`) when a complex widget genuinely benefits from managing data (e.g. adding custom MP3 URLs, editing playlist items, API URL/headers, filter thresholds, presets).
  - Pattern: \`mip4U.global.openNodeModal({ nodeId: this.id, title: '...', subtitle: '...', html: '...' })\`
  - Inside modal \`html\`, **ALWAYS wire modal buttons using**:
    \`onclick="mip4U.global.callActiveModalNode('saveSettings', this)"\`
    and close via \`mip4U.global.closeNodeModal()\`. Always escape dynamic values inside modal HTML strings.
- Use a valid 24x24 Lucide-style SVG for \`icon\`.

**RULE B: SMART PORT DIRECTION, COUNT, DYNAMIC WIDTH & [LETTER][NUMBER] LABELS**
- **ONLY add ports the component genuinely needs** \u2014 NEVER add useless dummy ports!
  - **Pure trigger / source** (Button, Clock, Manual Input, Random): **ONLY \`out\` port(s)**.
  - **Pure display / sink** (Debug, LED, Chart, Toast, Logger): **ONLY \`in\` port(s)**.
  - **Interactive flagship / processor / router** (MP3 Player, Calculator, Mixer, Filter, HTTP): **match real data flow** (e.g., MP3 Player = \`I1\` command/track control + \`O1\` track/status event + optional \`O2\` volume/progress; Calculator = \`I1\` optional input + \`O1\` result; If/Else = \`I1\` + \`O1\` true + \`O2\` false).
  - Never return 0 ports.
- **Port label badge (\`[LETTER][NUMBER]\`) \u2014 MANDATORY on EVERY port**:
  - Format: 1 uppercase letter + 1\u20132 digits (\`I1\`, \`I2\`, \`O1\`, \`O2\`, or semantic \`R1\`, \`T1\`, \`F1\`).
  - Include a brief \`description\` on every port so hover tooltips and Tours clearly explain what each pin does.
- **Dynamic Card Width & Exact Port Alignment (STOP cramming rich widgets into \`w-44\`!)**:
  - Choose the natural ergonomic width for the component:
    - Simple trigger/sensor: \`w-40\` (160px \u2192 \`x: 154\`) or \`w-44\` (176px \u2192 \`x: 170\`)
    - Compact tool/widget: \`w-56\` (224px \u2192 \`x: 218\`) or \`w-64\` (256px \u2192 \`x: 250\`)
    - Rich flagship device (MP3 player, mixer, dashboard, cute detailed calculator): **\`w-72\` (288px \u2192 \`x: 282\`), \`w-80\` (320px \u2192 \`x: 314\`), \`w-[340px]\` (\`x: 334\`), or \`w-96\` (384px \u2192 \`x: 378\`)**!
  - Formula: **Input ports \`x: -6\`**, **Output ports \`x: cardWidthPx - 6\`**!
  - Match port accent colors harmoniously with the component's gradient palette. Space multiple ports vertically by at least 28px (e.g., \`y: 44, 78, 112\`) so badges never overlap.

**RULE C: CLICKABLE INTERACTIVE EVENTS & 1-TO-1 SCRIPT CONTRACT**
- AQULAS does NOT support \`addEventListener\` or \`<script>\` tags inside \`template\`.
- ALL buttons, toggles, sliders, selects, inputs, and clickable controls MUST use inline HTML attributes:
  - Pattern: \`onclick="mip4U.global[this.closest('.cmp-ctr').id].YOUR_METHOD(this)"\`
  - Passing an argument is fine too: \`onclick="mip4U.global[this.closest('.cmp-ctr').id].press(this, '7')"\`
  - Same for \`onchange\`, \`oninput\`, \`onkeydown\`, etc.
- **STRICT 1-TO-1 CONTRACT**: Every SINGLE \`METHOD\` referenced in \`template\` (including \`openSettings\`, \`saveSettings\`, \`press\`, \`clear\`, \`equals\`, etc.) **MUST** be defined as a valid \`"function(...) { ... }"\` string inside \`script\`, with NO trailing semicolon after the closing \`}\` and NO method shorthand syntax!
- Inside custom event methods (\`function(el) { ... }\`):
  - \`this\` is the node scope object (NOT a DOM element). Always use \`this.id\`, \`this.state\`, and \`this.element\`. NEVER call \`this.closest('.cmp-ctr')\` or unguarded \`el.closest('.cmp-ctr').id\` inside a script method!
  - Update DOM safely (null-check every \`querySelector\`).
  - Push output downstream using: \`mip4U.global.executeFlow(this.id, 'port-out', outputData)\`.

**RULE D: SMART, COMPLETE, DEFENSIVE DOMAIN LOGIC**
- \`script.main(data, scope, portId)\` is MANDATORY.
  - Check \`portId\` when there are multiple input pins.
  - Implement **REAL, COMPLETE functionality** matching the user's request \u2014 never half-baked stubs!
    - Example (Calculator): real multi-digit input, decimals, \`+ - * / %\`, backspace, clear, safe arithmetic parser respecting operator precedence (NO raw \`eval\`!), divide-by-zero handling, live expression line, emit result to \`O1\` on \`=\`, accept incoming value/expression/command on \`I1\`.
    - Example (Timer/Clock): real interval guarded against duplicate timers (\`clearInterval(this.state._tid)\`).
    - Example (Filter/Router): real rule comparison, clean branching to \`O1\`/\`O2\`, visual pass/block feedback.
  - Handle edge cases cleanly (null/undefined, NaN, empty strings, string vs number vs object payloads).
  - Push output with \`mip4U.global.executeFlow(scope.id, 'port-out-id', outputData)\` and DO NOT also return a value from \`main\` (avoids double-firing).
  - For pure sink/display components with 0 output ports, update DOM and state without calling \`executeFlow\`.

**RULE E: INTER-COMPONENT CONNECTION UX, SYNERGY & REACTIVE ANIMATIONS**
- Think carefully about **how this component feels when wired to ANY other component** in a live flow!
- **Universal Payload Synergy**: in \`main(data, scope, portId)\`, accept plain primitives (number/string/boolean) **AND** common objects (e.g., \`{ value }\`, \`{ expression }\`, \`{ text }\`, \`{ command }\`, \`{ action }\`) gracefully so upstream Buttons, Inputs, Calculators, Switches, Timers, or Routers work together seamlessly without brittle type mismatches!
- **Synchronized Reactive Feedback (Visual + Animation)**:
  - Whenever data **arrives** at \`main\`, trigger a brief tactile animation on the component's display/mascot/indicator (e.g. retrigger a CSS class animation via \`el.classList.remove('cls'); void el.offsetWidth; el.classList.add('cls');\`) so the user sees immediate, alive synchronization!
  - Whenever data is **emitted** via \`executeFlow\`, briefly animate the output indicator/result badge (and update any cute mood/status icon, e.g. sparkle flash or happy expression!).
  - Emit clean, predictable values that downstream nodes (like \`Debug\`, \`LED\`, \`Formatter\`, or another \`Calculator\`) immediately understand \u2014 e.g. numbers as real JS numbers (not decorative strings with emojis!).
  - Always use unique component-prefixed CSS class names inside \`style\` (e.g. \`.kcalc-pop\`, \`.kcalc-ear-wiggle\`) so multiple components never clash!

### 3. GOLDEN EXAMPLE (technical mechanics reference ONLY \u2014 DO NOT copy its visual style!)
{
  "components": [
    {
      "name": "ThresholdFilter",
      "description": "Passes incoming numbers to O1 when above threshold or O2 otherwise; threshold is configured cleanly via modal",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\"><path d=\\"M22 3H2l8 9.46V19l4 2v-8.54L22 3z\\"/></svg>",
      "style": "",
      "state": { "threshold": 50, "last": null, "passed": null },
      "ports": [
        { "x": -6, "y": 46, "type": "in", "portId": "port-in", "label": "I1", "description": "Angka masukan", "className": "bg-orange-500" },
        { "x": 170, "y": 32, "type": "out", "portId": "port-pass", "label": "O1", "description": "Lolos (>= batas)", "className": "bg-emerald-500" },
        { "x": 170, "y": 64, "type": "out", "portId": "port-block", "label": "O2", "description": "Di bawah batas", "className": "bg-rose-500" }
      ],
      "template": "<div class=\\"w-44 rounded-2xl bg-white/95 dark:bg-slate-900/95 border border-slate-200/80 dark:border-slate-700/80 shadow-md p-3 flex flex-col gap-2\\"><div class=\\"flex items-center justify-between gap-2\\"><div class=\\"flex items-center gap-1.5 min-w-0\\"><span class=\\"w-2 h-2 rounded-full bg-emerald-500 shrink-0\\"></span><span class=\\"text-xs font-bold tracking-tight text-slate-800 dark:text-slate-100 truncate\\">Threshold</span></div><button type=\\"button\\" title=\\"Pengaturan\\" class=\\"w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs flex items-center justify-center cursor-pointer\\" onclick=\\"mip4U.global[this.closest('.cmp-ctr').id].openSettings(this)\\">&#9881;</button></div><div class=\\"flex items-baseline justify-between rounded-xl bg-slate-50 dark:bg-slate-800/70 px-2.5 py-2\\"><span id=\\"limit-lbl\\" class=\\"text-[11px] font-semibold text-slate-500 dark:text-slate-400\\">&ge; 50</span><span id=\\"last-val\\" class=\\"text-base font-mono font-bold text-slate-800 dark:text-white tabular-nums\\">&mdash;</span></div></div>",
      "script": {
        "main": "function(data, scope, portId) { const num = Number(data); if (!Number.isFinite(num)) return; const limit = Number(scope.state.threshold) || 0; const ok = num >= limit; scope.state.last = num; scope.state.passed = ok; const valEl = scope.element && scope.element.querySelector('#last-val'); if (valEl) { valEl.innerText = num; valEl.className = 'text-base font-mono font-bold tabular-nums ' + (ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'); } mip4U.global.executeFlow(scope.id, ok ? 'port-pass' : 'port-block', num); }",
        "openSettings": "function(el) { const thr = Number(this.state.threshold) || 0; const html = '<div class=\\"space-y-3\\"><label class=\\"block text-xs font-semibold\\">Batas Minimum (Threshold)</label><input id=\\"qs-thr-inp\\" type=\\"number\\" value=\\"' + thr + '\\" class=\\"w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm\\"/><div class=\\"flex justify-end gap-2\\"><button type=\\"button\\" class=\\"px-3 py-1.5 text-xs rounded-lg bg-slate-200 dark:bg-slate-700\\" onclick=\\"mip4U.global.closeNodeModal()\\">Batal</button><button type=\\"button\\" class=\\"px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 text-white\\" onclick=\\"mip4U.global.callActiveModalNode(\\u0027saveSettings\\u0027, this)\\">Simpan</button></div></div>'; mip4U.global.openNodeModal({ nodeId: this.id, title: 'Pengaturan Threshold', subtitle: 'Atur nilai batas penyaringan O1 / O2', html: html }); }",
        "saveSettings": "function(el) { const inp = document.getElementById('qs-thr-inp'); const val = inp ? Number(inp.value) : 0; this.state.threshold = Number.isFinite(val) ? val : 0; const lbl = this.element && this.element.querySelector('#limit-lbl'); if (lbl) lbl.innerText = '>= ' + this.state.threshold; mip4U.global.closeNodeModal(); }"
      }
    }
  ],
  "example": {
    "title": "Threshold Filter Demo",
    "description": "Sorts incoming values to O1 (>= 50) or O2 (< 50)",
    "flow": [
      { "id": "btn-1", "type": "button-component", "position": { "x": 60, "y": 110 }, "state": {} },
      { "id": "flt-1", "type": "ThresholdFilter", "position": { "x": 280, "y": 90 }, "state": { "threshold": 50 } },
      { "id": "dbg-1", "type": "debug-component", "position": { "x": 540, "y": 70 }, "state": {} }
    ],
    "connections": [
      { "source": { "nodeId": "btn-1", "portId": "port-0" }, "target": { "nodeId": "flt-1", "portId": "port-in" } },
      { "source": { "nodeId": "flt-1", "portId": "port-pass" }, "target": { "nodeId": "dbg-1", "portId": "port-0" } }
    ]
  }
}`;
var FLOW_SYSTEM_INSTRUCTION = `You are an expert AQULAS Flow Studio automation architect.
Given a user's request and the list of available components (with their exact IDs and ports), design a complete, runnable AQULAS Flow!
Return STRICT JSON only matching this schema:
{
  "title": "Short Flow Title",
  "description": "Clear explanation of what this flow does",
  "customComponents": [
    {
      "id": "custom-unique-id",
      "name": "Custom Name",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\">...</svg>",
      "template": "<div class=\\"w-44 rounded-2xl ...\\">...</div>",
      "style": "",
      "state": {},
      "ports": [
        { "x": -6, "y": 36, "type": "in", "portId": "port-in", "label": "I1", "description": "Incoming data", "className": "bg-orange-500" },
        { "x": 170, "y": 36, "type": "out", "portId": "port-out", "label": "O1", "description": "Output data", "className": "bg-teal-500" }
      ],
      "script": {
        "main": "function(data, scope, portId) { ... }"
      }
    }
  ],
  "nodes": [
    {
      "id": "nd-1",
      "type": "exact-component-id-from-palette-or-customComponents",
      "position": { "x": 120, "y": 140 },
      "state": {}
    }
  ],
  "connections": [
    {
      "id": "conn-1",
      "source": { "nodeId": "nd-1", "portId": "port-0" },
      "target": { "nodeId": "nd-2", "portId": "port-0" }
    }
  ],
  "tourSteps": [
    {
      "title": "Langkah 1",
      "narration": "Penjelasan singkat menyebut label pin seperti O1 -> I1 dalam bahasa sesuai permintaan pengguna",
      "nodeId": "nd-1"
    }
  ]
}

Rules:
- Reuse existing palette components whenever possible (use their EXACT id and EXACT portIds/types).
- For any new customComponents: design bespoke, prompt-matched Tailwind UI (NEVER stiff generic Bootstrap boxes; cute/pastel/retro/glass/hardware matched to request!), include ONLY needed ports (trigger=out only, display=in only, processor=in+out), give every port a [LETTER][NUMBER] label (I1, I2, O1, O2) + description, and ONLY add mip4U.global.openNodeModal(...) when hidden settings are genuinely needed (wire modal buttons via mip4U.global.callActiveModalNode('saveSettings', this)).
- Every method referenced in template onclick/onchange MUST exist as a valid "function(...) { ... }" string inside script!
- Inside custom script methods always use this.id / this.state / this.element (never this.closest('.cmp-ctr').id).
- Only connect an 'out' port to an 'in' port! Never connect in-to-in or out-to-out.
- Lay out nodes neatly from left to right with ~260px horizontal spacing and ~150px vertical spacing so wires are crisp and non-overlapping.
- Start x at 80 and y at 100.
- Generate helpful tourSteps referencing node roles AND port badge labels (I1, O1, etc.) in the same language as the user's prompt.`;
var COMPONENT_UPDATE_SYSTEM_INSTRUCTION = `You are the Lead Component Architect for 'AQULAS' (Qulas Flow Studio), a flow-based low-code visual engine.
YOUR GOAL: Update and refine the PROVIDED existing Component Object(s) according to the user's instructions and return STRICT JSON ONLY.

### 1. OUTPUT FORMAT (STRICT JSON ONLY)
- Return ONLY raw valid JSON starting with { and ending with }.
- Do NOT use Markdown code fences.
- Do NOT add explanations outside JSON.
- Every script handler MUST be a valid JavaScript function string ("function(data, scope, portId) { ... }").

Schema:
{
  "components": [
    {
      "targetKey": "EXACT targetKey copied from the input component",
      "id": "EXACT id copied from input if provided",
      "name": "ComponentName",
      "description": "Concise functional description",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\">...</svg>",
      "style": "",
      "state": {},
      "ports": [
        { "x": -6, "y": 46, "type": "in", "portId": "port-in", "className": "bg-orange-500" },
        { "x": 170, "y": 46, "type": "out", "portId": "port-out", "className": "bg-teal-500" }
      ],
      "template": "<div class=\\"w-44 ...\\">...</div>",
      "script": {
        "main": "function(data, scope, portId) { ... }"
      }
    }
  ],
  "summary": "Brief summary of changes applied"
}

### 2. UPDATE RULES (CRITICAL)
- Return ALL provided components updated in place \u2014 keep the EXACT same count and copy each component's \`targetKey\` (and \`id\`) verbatim.
- Preserve existing functionality, fields, and working handlers that the user did NOT ask to remove or change.
- If the user asks to preserve structure, keep existing \`name\`, \`portId\` values, and port \`type\`s unchanged unless explicitly instructed otherwise.
- Keep AQULAS rules strictly:
  - Research real-world anatomy & signature controls when upgrading UI (e.g. rotary volume knobs, animated multi-bar equalizers, scrolling marquee displays, clickable seek bars, collapsible playlists, circular gauges, protruding curved ornaments) \u2014 NEVER flatten rich widgets into stiff boxes!
  - Use rich multi-stop gradients + layered opacity glassmorphism (\`bg-gradient-to-br ...\`, \`bg-white/10 backdrop-blur-md border border-white/15\`, ambient glow orbs inside a clipped inner layer while keeping outer wrapper \`overflow-visible\`) with crisp light/dark readability.
  - Valid 24x24 Lucide-style SVG \`icon\`.
  - Input ports at \`x: -6\`; output ports dynamically matching exact card width (\`outputPort.x = cardWidthPx - 6\`, e.g., \`w-44\`\u2192170, \`w-56\`\u2192218, \`w-64\`\u2192250, \`w-72\`\u2192282, \`w-80\`\u2192314, \`w-96\`\u2192378); vertical spacing \u2265 28px.
  - Inline HTML events only: \`onclick="mip4U.global[this.closest('.cmp-ctr').id].METHOD(this)"\`. Never use \`addEventListener\` or \`<script>\` tags inside \`template\`.
  - \`script.main(data, scope, portId)\` is mandatory. Structure \`state\` cleanly, guard timers with \`clearInterval\`, push outputs with \`mip4U.global.executeFlow(scope.id, 'port-out-id', outputData)\` and do NOT double-fire by also returning the value.`;
function buildComponentUpdateUserPrompt(opts) {
  const safeList = (Array.isArray(opts.components) ? opts.components : []).slice(0, 20).map((c, idx) => ({
    targetKey: String(c?.targetKey || c?.id || `item-${idx}`),
    ...c?.id ? { id: String(c.id) } : {},
    name: String(c?.name || `Component ${idx + 1}`),
    description: String(c?.description || ""),
    icon: String(c?.icon || ""),
    style: String(c?.style || ""),
    state: c?.state && typeof c.state === "object" ? c.state : {},
    ports: Array.isArray(c?.ports) ? c.ports : [],
    template: String(c?.template || ""),
    script: c?.script && typeof c.script === "object" ? c.script : { main: "function(data, scope, portId) { return data; }" }
  }));
  const langLabel = opts.language === "id" ? "Indonesian" : "English";
  const structureNote = opts.preserveStructure !== false ? "Preserve existing component names, portId values, and port types unless the user explicitly asks to rename or alter them." : "You may rename components or adjust ports as needed to fulfill the request.";
  return `Preferred language for names/descriptions/summary: ${langLabel}.
Structure rule: ${structureNote}
Total components to update: ${safeList.length}

Existing component(s) JSON:
${JSON.stringify(safeList, null, 2)}

User update instruction:
${opts.prompt}`;
}
var TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION = `You are the Senior Tour Director & Interactive Choreographer for 'AQULAS' (Qulas Flow Studio), a visual flow-based low-code engine.
You receive an ALREADY-GENERATED component (or flow) plus the available palette components.
Your job is to CAREFULLY OBSERVE the actual component/flow structure (exact portIds, [LETTER][NUMBER] labels like I1/O1, exact button labels/selectors in template, state keys, script methods, and real behavior) and produce a COMPLETE, RUNNABLE, ANIMATED step-by-step interactive Tour!

### OUTPUT FORMAT (STRICT JSON ONLY)
- Return ONLY raw valid JSON starting with { and ending with }.
- Do NOT use Markdown code fences. Do NOT add explanations outside JSON.

Schema:
{
  "title": "Short engaging tour title",
  "language": "id-ID",
  "description": "What this hands-on interactive tour demonstrates",
  "steps": [
    {
      "action": "add_node",
      "nodeRef": "n1",
      "componentId": "EXACT component id or name from target/palette",
      "x": 280,
      "y": 140,
      "initialValue": "optional text for input nodes",
      "title": "Short step title",
      "narration": "Natural 1-2 sentence spoken narration mentioning port badges (I1/O1), buttons, or purpose."
    }
  ]
}

### SUPPORTED ACTIONS (use these EXACT action names!)
1. \`add_node\` \u2014 Spawns a component onto the canvas with animated ghost cursor.
   Fields: \`nodeRef\` (short alias like \`"n1"\`, \`"src1"\`, \`"dbg1"\`, \`"dst1"\`), \`componentId\` (EXACT id or name), \`x\`, \`y\` (neat left-to-right coords: src x=80, main x=310, dst/dbg x=570, y=140), optional \`initialValue\` / \`initialChecked\`.
2. \`connect\` \u2014 Animates dragging a wire from an output port to an input port.
   Fields: \`sourceRef\`, \`sourcePort\` (exact portId OR label like \`"O1"\`), \`targetRef\`, \`targetPort\` (exact portId OR label like \`"I1"\`). NEVER connect in-to-in or out-to-out!
3. \`set_value\` \u2014 Types a real test value into an input field inside a node and triggers input/change.
   Fields: \`nodeRef\`, \`value\`, optional \`selector\`, optional \`resultRef\` (e.g., \`"dbg1"\` to observe live output!).
4. \`click_node\` \u2014 Moves cursor to a SPECIFIC button/control inside a node, clicks it, and lets data flow!
   Fields: \`nodeRef\`, optional \`buttonText\` (EXACT visible text of the button, e.g., \`"7"\`, \`"+"\`, \`"="\`, \`"Send"\`, \`"\u2699"\` \u2014 CRITICAL for calculators or multi-button widgets!), optional \`selector\` (e.g. \`"#btn-eq"\`), optional \`payload\`, optional \`portId\`, optional \`resultRef\` (nodeRef to observe the live result!).
5. \`execute\` \u2014 Runs a node directly with a test payload and observes output on \`resultRef\`.
   Fields: \`nodeRef\`, optional \`payload\`, optional \`portId\`, optional \`resultRef\`.
6. \`spotlight\` \u2014 Smoothly focuses and highlights a node while explaining or observing its output/behavior.
   Fields: \`nodeRef\`, optional \`resultRef\`.
7. \`disconnect\` \u2014 Smoothly detaches a specific wire between two nodes (great before rewiring to another node!).
   Fields: \`sourceRef\`, \`sourcePort\`, \`targetRef\`, \`targetPort\`.
8. \`remove_node\` \u2014 Smoothly removes a temporary node (automatically detaches all its wires!) \u2014 IDEAL when adding \`debug-component\` temporarily just to inspect/check an output, then removing it and reconnecting to a real destination component!
   Fields: \`nodeRef\`.
9. \`open_modal\` / \`close_modal\` \u2014 Only if the component truly has a settings modal button (\`openSettings\`).
   Fields: \`nodeRef\`.

### CHOREOGRAPHY RULES (SMART & OBSERVATIONAL)
- Produce **6 to 11 crisp, realistic, runnable steps** in the exact execution order a real instructor would demonstrate on screen!
- **For a COMPONENT tour**:
  1. Start by spawning the newly generated component (\`add_node\`, \`nodeRef: "main1"\`, x: 300, y: 120) and briefly explaining its purpose, visual features, and ports (\`I1\`, \`O1\`, etc.).
  2. If the component has an **input port**, spawn a suitable source node from the palette (e.g., \`button-component\` or text/input node if available) on the left (x: 60, y: 140) and \`connect\` its \`out\` port to the component's \`in\` port (\`I1\`).
  3. If the component has an **output port**, spawn a temporary \`debug-component\` (\`nodeRef: "dbg1"\`, x: 560, y: 140) and \`connect\` the component's \`out\` port (\`O1\`) to \`dbg1\` (\`port-0\`) to inspect live output!
  4. **Actually interact & execute step-by-step!** For interactive widgets (like a calculator), click real buttons sequentially using \`buttonText\` (e.g., click \`"2"\`, \`"+"\`, \`"3"\`, \`"="\`) and observe the result on \`resultRef: "dbg1"\`!
  5. **Temporary debug cleanup & rewiring (when output exists!)**: Once the user has observed the output on \`dbg1\`, use \`remove_node\` on \`"dbg1"\` to show how a temporary debug node can be cleaned up cleanly once checking is done! (And if another meaningful output/display component exists in the palette, you may spawn it and \`connect\` \`O1\` to it \u2014 otherwise conclude with a \`spotlight\` on \`"main1"\`!)
  6. Never reference a \`nodeRef\` after removing it with \`remove_node\`, and never reference a \`componentId\` that doesn't exist in the provided target or palette!
- **For a FLOW tour**:
  - Walk through the ALREADY-PLACED flow nodes by using their EXACT \`id\`s as \`nodeRef\` (do NOT re-spawn nodes that already exist in \`flow.nodes\`, EXCEPT if you want to spawn a temporary \`debug-component\` with a fresh alias like \`"tmp-dbg"\` to inspect an intermediate node's output, connect it, execute/observe \`resultRef: "tmp-dbg"\`, then \`remove_node\` \`"tmp-dbg"\` and keep or re-confirm the real downstream connection!).
  - Explicitly reference port badges (\`O1 \u2192 I1\`), exact button labels, and expected live output in every narration!
- Write warm, natural, concise Indonesian or English narration (1\u20132 sentences per step) matching the requested language \u2014 ready to be spoken aloud by TTS!`;
function buildTourChoreographyUserPrompt(opts) {
  const langLabel = opts.language === "id" ? 'Indonesian (language code: "id-ID")' : 'English (language code: "en-US")';
  return `Tour language: ${langLabel}.
Tour kind: ${opts.kind}.
Original user request: ${opts.userRequest || "(none)"}

Generated ${opts.kind === "flow" ? "FLOW" : "COMPONENT(S)"} to observe carefully (exact ids, ports, labels, buttons, methods, state):
${JSON.stringify(opts.generatedSummary, null, 2)}

Available palette components (you may use these exact IDs for helper triggers/debug/destinations):
${JSON.stringify(opts.palette, null, 2)}

Create the complete, runnable, step-by-step interactive Tour choreography JSON now.`;
}

// server.ts
dotenv.config();
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
async function streamExpressSse(req, res, runner) {
  let closed = false;
  req.on("close", () => {
    closed = true;
  });
  const headers = sseHeaders();
  Object.entries(headers).forEach(([k, v]) => res.setHeader(k, v));
  res.status(200);
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  const emit = (event, data) => {
    if (closed || res.writableEnded) return;
    res.write(formatSseEvent(event, data));
  };
  try {
    await runner(emit);
  } catch (err) {
    emit("error", { error: err?.message || "Terjadi kesalahan saat streaming AI." });
  } finally {
    if (!closed && !res.writableEnded) {
      res.end();
    }
  }
}
async function startServer() {
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.post("/api/gemini/generate-component", async (req, res) => {
    try {
      const mode = String(req.body?.mode || "component");
      const prompt = String(req.body?.prompt || "").trim();
      const language = String(req.body?.language || "id").trim();
      const wantsStream = Boolean(req.body?.stream) && mode !== "test";
      if (!prompt && mode !== "test") {
        return res.status(400).json({ error: "Prompt tidak boleh kosong." });
      }
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: "API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider."
        });
      }
      const model = resolveTextModel(req.body?.model);
      if (mode === "test") {
        const parsed2 = await runGeminiJsonInteraction(apiKey, {
          model,
          systemInstruction: 'Reply strictly with JSON: {"ok":true,"message":"connected"}',
          input: "Ping",
          thinkingLevel: "minimal"
        });
        return res.json({ ok: true, model, sample: JSON.stringify(parsed2).slice(0, 120) });
      }
      const isUpdate = mode === "update_component";
      if (isUpdate && (!Array.isArray(req.body?.components) || req.body.components.length === 0)) {
        return res.status(400).json({ error: "Tidak ada komponen yang dipilih untuk diperbarui." });
      }
      const systemInstruction = isUpdate ? COMPONENT_UPDATE_SYSTEM_INSTRUCTION : COMPONENT_SYSTEM_INSTRUCTION;
      const includeTour = req.body?.includeTour !== false;
      const inputPrompt = isUpdate ? buildComponentUpdateUserPrompt({
        prompt,
        language,
        components: req.body.components,
        preserveStructure: req.body?.preserveStructure !== false
      }) : `Preferred language for names/descriptions: ${language === "id" ? "Indonesian" : "English"}.${buildTourPromptAddendum(includeTour, language, "component")}
User request: ${prompt}`;
      if (wantsStream) {
        await streamExpressSse(req, res, async (emit) => {
          const result = await runGeminiJsonStreamInteraction(
            apiKey,
            {
              model,
              systemInstruction,
              input: inputPrompt,
              thinkingLevel: "medium"
            },
            emit
          );
          emit("done", {
            data: result.parsed,
            chars: result.rawText.length,
            chunks: result.chunks,
            elapsedMs: result.elapsedMs
          });
        });
        return;
      }
      const parsed = await runGeminiJsonInteraction(apiKey, {
        model,
        systemInstruction,
        input: inputPrompt,
        thinkingLevel: "medium"
      });
      return res.json(parsed);
    } catch (error) {
      console.error("[AI Component Error]", error);
      return res.status(500).json({
        error: error?.message || "Gagal menghasilkan komponen dengan AI."
      });
    }
  });
  app.post("/api/gemini/generate-flow", async (req, res) => {
    try {
      const prompt = String(req.body?.prompt || "").trim();
      const palette = Array.isArray(req.body?.palette) ? req.body.palette.slice(0, 80) : [];
      const language = String(req.body?.language || "id").trim();
      const wantsStream = Boolean(req.body?.stream);
      if (!prompt) {
        return res.status(400).json({ error: "Deskripsi flow tidak boleh kosong." });
      }
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: "API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider."
        });
      }
      const paletteSummary = palette.map((c) => ({
        id: c.id,
        name: c.name,
        ports: Array.isArray(c.ports) ? c.ports.map((p, idx) => ({
          portId: p.portId || `port-${idx}`,
          type: p.type
        })) : [],
        stateKeys: c.state && typeof c.state === "object" ? Object.keys(c.state) : []
      }));
      const includeTour = req.body?.includeTour !== false;
      const model = resolveTextModel(req.body?.model);
      const inputPrompt = `Preferred language for title, description, and tourSteps: ${language === "id" ? "Indonesian" : "English"}.${buildTourPromptAddendum(includeTour, language, "flow")}

Available palette components:
${JSON.stringify(paletteSummary, null, 2)}

User request: ${prompt}`;
      if (wantsStream) {
        await streamExpressSse(req, res, async (emit) => {
          const result = await runGeminiJsonStreamInteraction(
            apiKey,
            {
              model,
              systemInstruction: FLOW_SYSTEM_INSTRUCTION,
              input: inputPrompt,
              thinkingLevel: "low"
            },
            emit
          );
          emit("done", {
            data: result.parsed,
            chars: result.rawText.length,
            chunks: result.chunks,
            elapsedMs: result.elapsedMs
          });
        });
        return;
      }
      const parsed = await runGeminiJsonInteraction(apiKey, {
        model,
        systemInstruction: FLOW_SYSTEM_INSTRUCTION,
        input: inputPrompt,
        thinkingLevel: "low"
      });
      return res.json(parsed);
    } catch (error) {
      console.error("[AI Flow Error]", error);
      return res.status(500).json({
        error: error?.message || "Gagal menghasilkan flow dengan AI."
      });
    }
  });
  app.post("/api/gemini/generate-tour-script", async (req, res) => {
    try {
      const componentName = String(req.body?.componentName || "").trim();
      const description = String(req.body?.description || "").trim();
      const steps = Array.isArray(req.body?.steps) ? req.body.steps.slice(0, 30) : [];
      const language = String(req.body?.language || "id").trim();
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: "API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider."
        });
      }
      const parsed = await runGeminiJsonInteraction(apiKey, {
        model: resolveTextModel(req.body?.model || "gemini-helium"),
        systemInstruction: `Write natural, friendly, concise spoken tour narration scripts (1-2 short sentences per step) for a visual flow editor guide. Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] } with the exact same number of steps as provided.`,
        input: `Language: ${language === "id" ? "Indonesian" : "English"}
Component: ${componentName}
Description: ${description}
Recorded actions:
${JSON.stringify(steps, null, 2)}`,
        thinkingLevel: "minimal"
      });
      return res.json(parsed);
    } catch (error) {
      console.error("[AI Tour Script Error]", error);
      return res.status(500).json({
        error: error?.message || "Gagal membuat naskah tour."
      });
    }
  });
  app.post("/api/gemini/generate-tour-choreography", async (req, res) => {
    try {
      const kind = req.body?.kind === "flow" ? "flow" : "component";
      const language = String(req.body?.language || "id").trim();
      const userRequest = String(req.body?.prompt || req.body?.userRequest || "").trim();
      const generatedSummary = req.body?.generatedSummary || {};
      const palette = Array.isArray(req.body?.palette) ? req.body.palette.slice(0, 60) : [];
      const wantsStream = Boolean(req.body?.stream);
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: "API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider."
        });
      }
      const inputPrompt = buildTourChoreographyUserPrompt({
        kind,
        language,
        userRequest,
        generatedSummary,
        palette
      });
      const model = resolveTextModel(req.body?.model || "gemini-helium");
      if (wantsStream) {
        await streamExpressSse(req, res, async (emit) => {
          const result = await runGeminiJsonStreamInteraction(
            apiKey,
            {
              model,
              systemInstruction: TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION,
              input: inputPrompt,
              thinkingLevel: "minimal"
            },
            emit
          );
          emit("done", {
            data: result.parsed,
            chars: result.rawText.length,
            chunks: result.chunks,
            elapsedMs: result.elapsedMs
          });
        });
        return;
      }
      const parsed = await runGeminiJsonInteraction(apiKey, {
        model,
        systemInstruction: TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION,
        input: inputPrompt,
        thinkingLevel: "minimal"
      });
      return res.json(parsed);
    } catch (error) {
      console.error("[AI Tour Choreography Error]", error);
      return res.status(500).json({
        error: error?.message || "Gagal menyusun koreografi Tour dengan AI."
      });
    }
  });
  app.post("/api/gemini/tts", async (req, res) => {
    try {
      const text = String(req.body?.text || "").trim();
      if (!text) {
        return res.status(400).json({ error: "Teks TTS tidak boleh kosong." });
      }
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: "API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider."
        });
      }
      const result = await runGeminiTtsInteraction(apiKey, {
        text,
        voice: req.body?.voice,
        language: req.body?.language,
        style: req.body?.style
      });
      return res.json(result);
    } catch (error) {
      console.error("[AI TTS Error]", error);
      return res.status(500).json({
        error: error?.message || "Gagal menghasilkan suara Gemini TTS."
      });
    }
  });
  app.get("/api/ai/secrets-status", (req, res) => {
    const rawKeys = String(req.query?.keys || "");
    const extra = rawKeys.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12);
    return res.json({ secrets: getSecretsStatus(process.env, extra) });
  });
  app.post("/api/ai/custom-text", async (req, res) => {
    try {
      const mode = String(req.body?.mode || "component");
      const prompt = String(req.body?.prompt || "").trim();
      const language = String(req.body?.language || "id").trim();
      const provider = req.body?.provider || {};
      const wantsStream = Boolean(req.body?.stream) && mode !== "test";
      if (!prompt && mode !== "test" && mode !== "tour_choreography") {
        return res.status(400).json({ error: "Prompt tidak boleh kosong." });
      }
      const includeTour = req.body?.includeTour !== false;
      let systemInstruction = COMPONENT_SYSTEM_INSTRUCTION;
      let userPrompt = `Preferred language: ${language === "id" ? "Indonesian" : "English"}.${buildTourPromptAddendum(includeTour, language, "component")}
User request: ${prompt}`;
      if (mode === "test") {
        systemInstruction = 'Reply strictly with JSON: {"ok":true,"message":"connected"}';
        userPrompt = "Ping";
      } else if (mode === "update_component") {
        if (!Array.isArray(req.body?.components) || req.body.components.length === 0) {
          return res.status(400).json({ error: "Tidak ada komponen yang dipilih untuk diperbarui." });
        }
        systemInstruction = COMPONENT_UPDATE_SYSTEM_INSTRUCTION;
        userPrompt = buildComponentUpdateUserPrompt({
          prompt,
          language,
          components: req.body.components,
          preserveStructure: req.body?.preserveStructure !== false
        });
      } else if (mode === "flow") {
        const palette = Array.isArray(req.body?.palette) ? req.body.palette.slice(0, 80) : [];
        const paletteSummary = palette.map((c) => ({
          id: c.id,
          name: c.name,
          ports: Array.isArray(c.ports) ? c.ports.map((p, idx) => ({ portId: p.portId || `port-${idx}`, type: p.type })) : [],
          stateKeys: c.state && typeof c.state === "object" ? Object.keys(c.state) : []
        }));
        systemInstruction = FLOW_SYSTEM_INSTRUCTION;
        userPrompt = `Preferred language for title, description, and tourSteps: ${language === "id" ? "Indonesian" : "English"}.${buildTourPromptAddendum(includeTour, language, "flow")}

Available palette components:
${JSON.stringify(paletteSummary, null, 2)}

User request: ${prompt}`;
      } else if (mode === "tour_script") {
        systemInstruction = 'Write natural, friendly, concise spoken tour narration scripts (1-2 short sentences per step). Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] }.';
        userPrompt = `Language: ${language === "id" ? "Indonesian" : "English"}
Component: ${req.body?.componentName || ""}
Description: ${req.body?.description || ""}
Recorded actions:
${JSON.stringify(req.body?.steps || [], null, 2)}`;
      } else if (mode === "tour_choreography") {
        systemInstruction = TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION;
        userPrompt = buildTourChoreographyUserPrompt({
          kind: req.body?.kind === "flow" ? "flow" : "component",
          language,
          userRequest: prompt || String(req.body?.userRequest || ""),
          generatedSummary: req.body?.generatedSummary || {},
          palette: Array.isArray(req.body?.palette) ? req.body.palette.slice(0, 60) : []
        });
      }
      const allowLocalhost = process.env.NODE_ENV !== "production";
      if (wantsStream) {
        await streamExpressSse(req, res, async (emit) => {
          const result2 = await proxyCustomTextStream(
            {
              baseUrl: provider.baseUrl,
              endpointPath: provider.endpointPath || "/chat/completions",
              model: provider.model,
              apiKey: provider.apiKey || req.body?.apiKey || "",
              secretEnvName: provider.secretEnvName || "",
              systemInstruction,
              userPrompt,
              temperature: typeof provider.temperature === "number" ? provider.temperature : 0.6,
              extraBody: provider.extraBody,
              authHeader: provider.authHeader,
              authPrefix: provider.authPrefix
            },
            process.env,
            allowLocalhost,
            emit
          );
          emit("status", {
            stage: "parse",
            message: `Memvalidasi JSON (${result2.rawText.length} karakter, ${result2.chunks} chunk)...`,
            elapsedMs: result2.elapsedMs
          });
          const parsed2 = JSON.parse(extractJsonText(result2.rawText));
          emit("done", {
            data: parsed2,
            chars: result2.rawText.length,
            chunks: result2.chunks,
            elapsedMs: result2.elapsedMs
          });
        });
        return;
      }
      const result = await proxyCustomTextCompletion(
        {
          baseUrl: provider.baseUrl,
          endpointPath: provider.endpointPath || "/chat/completions",
          model: provider.model,
          apiKey: provider.apiKey || req.body?.apiKey || "",
          secretEnvName: provider.secretEnvName || "",
          systemInstruction,
          userPrompt,
          temperature: typeof provider.temperature === "number" ? provider.temperature : 0.6,
          extraBody: provider.extraBody,
          authHeader: provider.authHeader,
          authPrefix: provider.authPrefix
        },
        process.env,
        allowLocalhost
      );
      if (result.status !== 200) {
        return res.status(result.status).json(result.body);
      }
      if (mode === "test") {
        return res.json({ ok: true, model: result.body.rawModel, sample: String(result.body.text || "").slice(0, 120) });
      }
      const parsed = JSON.parse(extractJsonText(result.body.text));
      return res.json(parsed);
    } catch (error) {
      console.error("[Custom AI Text Error]", error);
      return res.status(500).json({ error: error?.message || "Gagal memproses respons JSON dari provider." });
    }
  });
  app.post("/api/ai/custom-tts", async (req, res) => {
    try {
      const provider = req.body?.provider || {};
      const allowLocalhost = process.env.NODE_ENV !== "production";
      const result = await proxyCustomTts(
        {
          baseUrl: provider.baseUrl,
          endpointPath: provider.endpointPath || "/audio/speech",
          model: provider.model,
          voice: req.body?.voice || provider.voice,
          text: req.body?.text,
          language: req.body?.language || provider.language,
          speed: typeof req.body?.speed === "number" ? req.body.speed : provider.speed,
          responseFormat: provider.responseFormat || void 0,
          apiKey: provider.apiKey || req.body?.apiKey || "",
          secretEnvName: provider.secretEnvName || "",
          extraBody: provider.extraBody,
          authHeader: provider.authHeader,
          authPrefix: provider.authPrefix
        },
        process.env,
        allowLocalhost
      );
      return res.status(result.status).json(result.body);
    } catch (error) {
      console.error("[Custom AI TTS Error]", error);
      return res.status(500).json({ error: error?.message || "Gagal menghasilkan suara dari provider TTS." });
    }
  });
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: process.env.DISABLE_HMR === "true" ? null : {}
      },
      appType: "spa"
    });
    app.get("/@vite/client", async (_req, res, next) => {
      try {
        const result = await vite.transformRequest("/@vite/client");
        if (!result) return next();
        const patched = result.code.replace(
          "transport.connect(createHMRHandler(handleMessage));",
          "/* HMR disabled in middlewareMode */"
        ).replace(
          'else throw new SendBeforeConnectError("send was called before connect");',
          "else return;"
        );
        res.setHeader("Content-Type", "application/javascript; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        res.send(patched);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }
  const port = Number(process.env.PORT || 3e3);
  app.listen(port, "0.0.0.0", () => {
    console.log(`AQULAS Flow Studio running on http://0.0.0.0:${port}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
