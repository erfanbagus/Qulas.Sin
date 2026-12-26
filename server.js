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
    upstream = await fetch(fullUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });
  } catch (err) {
    return {
      status: 502,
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
  const payload = {
    input: text,
    ...params.model ? { model: String(params.model).trim() } : {},
    ...params.voice ? { voice: String(params.voice).trim() } : {},
    ...params.responseFormat ? { response_format: String(params.responseFormat).trim() } : { response_format: "mp3" },
    ...typeof params.speed === "number" ? { speed: Math.max(0.5, Math.min(2, params.speed)) } : {},
    ...params.extraBody && typeof params.extraBody === "object" ? params.extraBody : {}
  };
  let upstream;
  try {
    upstream = await fetch(fullUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(payload)
    });
  } catch (err) {
    return {
      status: 502,
      body: { error: `Gagal menghubungi provider TTS (${fullUrl}): ${err?.message || "Network/DNS error"}` }
    };
  }
  if (!upstream.ok) {
    const errText = await upstream.text();
    const outStatus = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
    const isCfDns = upstream.status === 530 || /error code:\s*(1016|1033)/i.test(errText);
    const errMsg = isCfDns ? `Provider TTS tidak dapat dijangkau (530 / Origin DNS Error) di ${fullUrl}. Periksa kembali Base URL provider Anda.` : `Provider TTS error (${upstream.status}): ${errText.slice(0, 320)}`;
    return {
      status: outStatus,
      body: { error: errMsg }
    };
  }
  const contentType = upstream.headers.get("content-type") || "audio/mpeg";
  if (contentType.includes("application/json")) {
    const json = await upstream.json();
    const audioBase64 = json?.audio || json?.data || json?.audio_base64 || "";
    if (!audioBase64) {
      return { status: 502, body: { error: "Respons JSON provider TTS tidak berisi data audio base64." } };
    }
    return {
      status: 200,
      body: {
        audio: audioBase64,
        mimeType: json?.mimeType || json?.mime_type || "audio/mpeg",
        voice: params.voice || "",
        model: params.model || "custom-tts"
      }
    };
  }
  const buffer = await upstream.arrayBuffer();
  return {
    status: 200,
    body: {
      audio: arrayBufferToBase64(buffer),
      mimeType: contentType.split(";")[0].trim() || "audio/mpeg",
      voice: params.voice || "",
      model: params.model || "custom-tts"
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
var COMPONENT_SYSTEM_INSTRUCTION = `You are an expert AQULAS Flow Studio component architect.
Return STRICT JSON only (no markdown fences, no commentary outside JSON) following this schema:
{
  "components": [
    {
      "name": "Component Name",
      "description": "Short description",
      "icon": "<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"24\\" height=\\"24\\" viewBox=\\"0 0 24 24\\" fill=\\"none\\" stroke=\\"currentColor\\" stroke-width=\\"2\\" stroke-linecap=\\"round\\" stroke-linejoin=\\"round\\">...</svg>",
      "template": "<div class=\\"w-44 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-sm overflow-hidden\\">...</div>",
      "style": "",
      "state": { "value": 0 },
      "ports": [
        { "x": -6, "y": 28, "type": "in", "portId": "port-0", "className": "bg-sky-500" },
        { "x": 170, "y": 28, "type": "out", "portId": "port-1", "className": "bg-emerald-500" }
      ],
      "script": {
        "main": "function(data, scope, portId) { return data; }"
      }
    }
  ],
  "example": {
    "title": "Demo Flow",
    "description": "How to wire this component",
    "nodes": [],
    "connections": []
  }
}

Rules:
- Every icon MUST be a valid 24x24 SVG with width="24" height="24" viewBox="0 0 24 24".
- Use plain inline HTML event handlers calling mip4U.global[this.closest('.cmp-ctr').id].FUNC_NAME(this).
- Every script entry MUST be a valid JavaScript function string (e.g. "function(data, scope, portId) { ... }").
- When pushing output downstream from an event or main(), call mip4U.global.executeFlow(scope.id, 'port-out-id', outputData).
- Input ports go near x: -6 on the left; output ports go near the right edge matching the component width (e.g. w-44 is 176px, so x: 170). Vertically space multiple ports by at least 24px (e.g., y: 24, 52, 80).
- Support rich data types in state where appropriate (strings, numbers, booleans, arrays, objects).`;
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

// server.ts
dotenv.config();
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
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
      const parsed = await runGeminiJsonInteraction(apiKey, {
        model,
        systemInstruction: COMPONENT_SYSTEM_INSTRUCTION,
        input: `Preferred language for names/descriptions: ${language === "id" ? "Indonesian" : "English"}.
User request: ${prompt}`,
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
      const parsed = await runGeminiJsonInteraction(apiKey, {
        model: resolveTextModel(req.body?.model),
        systemInstruction: FLOW_SYSTEM_INSTRUCTION,
        input: `Preferred language for title, description, and tourSteps: ${language === "id" ? "Indonesian" : "English"}.

Available palette components:
${JSON.stringify(paletteSummary, null, 2)}

User request: ${prompt}`,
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
      if (!prompt && mode !== "test") {
        return res.status(400).json({ error: "Prompt tidak boleh kosong." });
      }
      let systemInstruction = COMPONENT_SYSTEM_INSTRUCTION;
      let userPrompt = `Preferred language: ${language === "id" ? "Indonesian" : "English"}.
User request: ${prompt}`;
      if (mode === "test") {
        systemInstruction = 'Reply strictly with JSON: {"ok":true,"message":"connected"}';
        userPrompt = "Ping";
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
          responseFormat: provider.responseFormat || "mp3",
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
        hmr: process.env.DISABLE_HMR !== "true",
        watch: process.env.DISABLE_HMR === "true" ? null : {}
      },
      appType: "spa"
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
