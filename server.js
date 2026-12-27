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
      "state": { "count": 0 },
      "ports": [
        { "x": -6, "y": 46, "type": "in", "portId": "port-in", "className": "bg-orange-500" },
        { "x": 170, "y": 46, "type": "out", "portId": "port-out", "className": "bg-teal-500" }
      ],
      "template": "<div class=\\"w-44 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-sm overflow-hidden\\">...</div>",
      "script": {
        "main": "function(data, scope, portId) { ... }",
        "onAction": "function(el) { ... }"
      }
    }
  ],
  "example": {
    "title": "Example Usage",
    "description": "Demonstrates the component logic clearly",
    "flow": [
      { "id": "demo-1", "type": "ComponentName", "position": { "x": 100, "y": 100 }, "state": { "count": 0 } },
      { "id": "demo-2", "type": "debug-component", "position": { "x": 380, "y": 100 }, "state": {} }
    ],
    "connections": [
      { "source": { "nodeId": "demo-1", "portId": "port-out" }, "target": { "nodeId": "demo-2", "portId": "port-0" } }
    ]
  }
}

### 2. ARCHITECTURE RULES (CRITICAL)

**RULE A: UI & STYLING (Tailwind CSS)**
- Use clean Tailwind CSS classes inside \`template\` with crisp light/dark support (\`bg-white dark:bg-slate-900\`, \`text-slate-800 dark:text-slate-100\`, \`border-slate-200 dark:border-slate-700\`).
- Keep components compact, readable, and visually polished (header bar + interactive body).
- Use a valid 24x24 Lucide-style SVG for \`icon\`.
- Stop pointer drag bubbling on interactive inputs/buttons only when helpful (do NOT break normal button clicks).

**RULE B: SMART PIN (PORT) RULES**
- **Flexible pins**: Design the exact \`in\` and \`out\` pins needed by the component \u2014 do NOT add pointless dummy pins.
- **Default rule**: Any standard processing or interactive component should include **at least 1 \`in\` pin AND at least 1 \`out\` pin** (e.g. \`port-in\` and \`port-out\`).
- **Exception**: Only omit \`in\` for pure trigger/source components (e.g. Button/Clock with 1+ \`out\` only), and only omit \`out\` for pure display/sink components (e.g. LED/Logger/Debug with 1+ \`in\` only). Never return 0 ports.
- **Port Positioning (aligned to card width)**:
  - Input ports: \`x: -6\` (left edge), \`className: "bg-orange-500"\`.
  - Output ports: match card right edge (\`w-40\`=160px \u2192 \`x: 154\`, \`w-44\`=176px \u2192 \`x: 170\`, \`w-48\`=192px \u2192 \`x: 186\`, \`w-52\`=208px \u2192 \`x: 202\`, \`w-56\`=224px \u2192 \`x: 218\`), \`className: "bg-teal-500"\`.
  - Space multiple ports vertically by at least 26px (e.g., \`y: 44, 70, 96\`) so they never overlap the header or each other.
  - Use clear, semantic \`portId\` values (\`port-in\`, \`port-reset\`, \`port-out\`, \`port-out-true\`, \`port-out-false\`).

**RULE C: CLICKABLE INTERACTIVE EVENTS**
- AQULAS does NOT support \`addEventListener\` or \`<script>\` tags inside \`template\`.
- ALL buttons, toggles, sliders, selects, inputs, and clickable controls MUST use inline HTML attributes calling the node instance:
  - Pattern: \`onclick="mip4U.global[this.closest('.cmp-ctr').id].YOUR_METHOD(this)"\`
  - Same for \`onchange\`, \`oninput\`, \`onkeydown\`, etc.
- Inside custom event methods (\`function(el) { ... }\`):
  - \`this\` is the node scope object (NOT a DOM element). Always use \`this.id\`, \`this.state\`, and \`this.element\`. NEVER call \`this.closest('.cmp-ctr')\` or unguarded \`el.closest('.cmp-ctr').id\` inside a script method, and never replace an ancestor's \`innerHTML\` before reading attributes from \`el\`.
  - Update DOM safely (check element exists before writing \`innerText\`/\`value\`).
  - Push output downstream using: \`mip4U.global.executeFlow(this.id, 'port-out', outputData)\`.

**RULE D: SCRIPT & FLOW LOGIC**
- \`script.main(data, scope, portId)\` is MANDATORY.
  - Handle incoming data cleanly by checking \`portId\` when there are multiple input pins (e.g. \`if (portId === 'port-reset') { ... }\`).
  - Guard DOM lookups with null checks (\`const el = scope.element?.querySelector('#display'); if (el) el.innerText = ...;\`).
  - Push output with \`mip4U.global.executeFlow(scope.id, 'port-out-id', outputData)\` and DO NOT also return a value from \`main\` (returning + calling executeFlow would double-fire outputs).
  - Never leave placeholder code like \`return data;\` when the component is supposed to transform, display, filter, toggle, or emit events.

### 3. GOLDEN EXAMPLE
{
  "components": [
    {
      "name": "SmartCounter",
      "description": "Interactive counter with +1, Reset button, incoming pulse input, and live output",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\"><rect x=\\"3\\" y=\\"4\\" width=\\"18\\" height=\\"16\\" rx=\\"2\\"/><path d=\\"M8 12h4\\"/><path d=\\"M10 10v4\\"/><path d=\\"M16 10v4\\"/></svg>",
      "style": "",
      "state": { "count": 0, "step": 1 },
      "ports": [
        { "x": -6, "y": 48, "type": "in", "portId": "port-in", "className": "bg-orange-500" },
        { "x": -6, "y": 76, "type": "in", "portId": "port-reset", "className": "bg-rose-500" },
        { "x": 170, "y": 60, "type": "out", "portId": "port-out", "className": "bg-teal-500" }
      ],
      "template": "<div class=\\"w-44 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-sm flex flex-col overflow-hidden\\"><div class=\\"bg-indigo-600 text-white text-[11px] font-bold px-3 py-1.5 flex items-center justify-between\\"><span>Smart Counter</span><span class=\\"opacity-80 text-[10px]\\">+1</span></div><div class=\\"p-3 flex flex-col gap-2\\"><div class=\\"flex items-center justify-between gap-2\\"><span id=\\"display\\" class=\\"text-2xl font-mono font-bold text-slate-800 dark:text-slate-100 tabular-nums\\">0</span><div class=\\"flex items-center gap-1\\"><button type=\\"button\\" class=\\"px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white text-xs rounded-md font-bold cursor-pointer\\" onclick=\\"mip4U.global[this.closest('.cmp-ctr').id].increment(this)\\">+</button><button type=\\"button\\" class=\\"px-2 py-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs rounded-md font-bold cursor-pointer\\" onclick=\\"mip4U.global[this.closest('.cmp-ctr').id].reset(this)\\">R</button></div></div></div></div>",
      "script": {
        "main": "function(data, scope, portId) { if (portId === 'port-reset') { scope.state.count = 0; } else if (data !== undefined && data !== null) { const inc = typeof data === 'number' ? data : Number(scope.state.step || 1); scope.state.count = (Number(scope.state.count) || 0) + (Number.isFinite(inc) ? inc : 1); } const disp = scope.element && scope.element.querySelector('#display'); if (disp) disp.innerText = scope.state.count; mip4U.global.executeFlow(scope.id, 'port-out', scope.state.count); }",
        "increment": "function(el) { this.state.count = (Number(this.state.count) || 0) + (Number(this.state.step) || 1); const disp = this.element && this.element.querySelector('#display'); if (disp) disp.innerText = this.state.count; mip4U.global.executeFlow(this.id, 'port-out', this.state.count); }",
        "reset": "function(el) { this.state.count = 0; const disp = this.element && this.element.querySelector('#display'); if (disp) disp.innerText = 0; mip4U.global.executeFlow(this.id, 'port-out', 0); }"
      }
    }
  ],
  "example": {
    "title": "Smart Counter Demo",
    "description": "Counts incoming pulses or direct button clicks and emits the total",
    "flow": [
      { "id": "ctr-1", "type": "SmartCounter", "position": { "x": 160, "y": 100 }, "state": { "count": 0, "step": 1 } },
      { "id": "dbg-1", "type": "debug-component", "position": { "x": 420, "y": 100 }, "state": {} }
    ],
    "connections": [
      { "source": { "nodeId": "ctr-1", "portId": "port-out" }, "target": { "nodeId": "dbg-1", "portId": "port-0" } }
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
      "template": "<div>...</div>",
      "style": "",
      "state": {},
      "ports": [
        { "x": -6, "y": 24, "type": "in", "portId": "port-0", "className": "bg-sky-500" },
        { "x": 160, "y": 24, "type": "out", "portId": "port-1", "className": "bg-emerald-500" }
      ],
      "script": {
        "main": "function(data, scope, portId) { return data; }"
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
      "narration": "Penjelasan singkat dalam bahasa sesuai permintaan pengguna",
      "nodeId": "nd-1"
    }
  ]
}

Rules:
- Reuse existing palette components whenever possible (use their EXACT id and EXACT portIds/types).
- Only connect an 'out' port to an 'in' port! Never connect in-to-in or out-to-out.
- Lay out nodes neatly from left to right with ~260px horizontal spacing and ~150px vertical spacing so wires are crisp and non-overlapping.
- Start x at 80 and y at 100.
- Generate helpful tourSteps explaining how the flow works in the same language as the user's prompt.`;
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
  - Valid 24x24 Lucide-style SVG \`icon\`.
  - Clean Tailwind CSS with light/dark support (\`bg-white dark:bg-slate-900\`, \`text-slate-800 dark:text-slate-100\`, \`border-slate-200 dark:border-slate-700\`).
  - Input ports at \`x: -6\`; output ports matching card width (\`w-40\`\u2192154, \`w-44\`\u2192170, \`w-48\`\u2192186, \`w-52\`\u2192202, \`w-56\`\u2192218); vertical spacing \u2265 26px.
  - Inline HTML events only: \`onclick="mip4U.global[this.closest('.cmp-ctr').id].METHOD(this)"\`. Never use \`addEventListener\` or \`<script>\` tags inside \`template\`.
  - \`script.main(data, scope, portId)\` is mandatory. Push outputs with \`mip4U.global.executeFlow(scope.id, 'port-out-id', outputData)\` and do NOT double-fire by also returning the value.`;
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
      const inputPrompt = isUpdate ? buildComponentUpdateUserPrompt({
        prompt,
        language,
        components: req.body.components,
        preserveStructure: req.body?.preserveStructure !== false
      }) : `Preferred language for names/descriptions: ${language === "id" ? "Indonesian" : "English"}.
User request: ${prompt}`;
      if (wantsStream) {
        await streamExpressSse(req, res, async (emit) => {
          const result = await runGeminiJsonStreamInteraction(
            apiKey,
            {
              model,
              systemInstruction,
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
        systemInstruction,
        input: inputPrompt,
        thinkingLevel: "low"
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
      const model = resolveTextModel(req.body?.model);
      const inputPrompt = `Preferred language for title, description, and tourSteps: ${language === "id" ? "Indonesian" : "English"}.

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
      if (!prompt && mode !== "test") {
        return res.status(400).json({ error: "Prompt tidak boleh kosong." });
      }
      let systemInstruction = COMPONENT_SYSTEM_INSTRUCTION;
      let userPrompt = `Preferred language: ${language === "id" ? "Indonesian" : "English"}.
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
        userPrompt = `Preferred language for title, description, and tourSteps: ${language === "id" ? "Indonesian" : "English"}.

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
