import { GoogleGenAI } from '@google/genai';

export interface Env {
  GEMINI_API_KEY?: string;
}

export interface PagesContext {
  request: Request;
  env: Env;
}

export const ALLOWED_TEXT_MODELS = new Set([
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.5-pro',
  'gemini-2.0-flash',
]);

export const ALLOWED_TTS_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

export function resolveTextModel(raw: unknown): string {
  const name = String(raw || '').trim();
  if (ALLOWED_TEXT_MODELS.has(name)) return name;
  if (/^gemini-[a-z0-9._-]+$/i.test(name)) return name;
  return 'gemini-helium';
}

export function resolveTtsVoice(raw: unknown): string {
  const voice = String(raw || '').trim();
  return ALLOWED_TTS_VOICES.has(voice) ? voice : 'Kore';
}

export function resolveGeminiApiKey(userApiKey: unknown, envApiKey: unknown): string {
  const userKey = String(userApiKey || '').trim();
  if (userKey) return userKey;
  return String(envApiKey || '').trim();
}

export function createGeminiClients(apiKey: string) {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  // Audio transcription and TTS require v1beta (SDK 3.0+ defaults to v1).
  const audioAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return { ai, audioAi };
}

export async function runGeminiJsonInteraction(
  apiKey: string,
  opts: {
    model: string;
    systemInstruction: string;
    input: string;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  }
): Promise<any> {
  const { ai } = createGeminiClients(apiKey);
  const model = resolveTextModel(opts.model);

  try {
    const interaction = await ai.interactions.create({
      model,
      system_instruction: opts.systemInstruction,
      input: opts.input,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
      },
      generation_config: {
        thinking_level: opts.thinkingLevel || 'low',
      },
      store: false,
    });
    const raw = extractJsonText(interaction.output_text);
    return JSON.parse(raw);
  } catch (interactionErr) {
    // Fallback to standard models.generateContent for public Google AI Studio keys/models
    try {
      const response = await ai.models.generateContent({
        model,
        contents: opts.input,
        config: {
          systemInstruction: opts.systemInstruction,
          responseMimeType: 'application/json',
        },
      });
      const raw = extractJsonText(response.text);
      return JSON.parse(raw);
    } catch {
      throw interactionErr;
    }
  }
}

export async function runGeminiTtsInteraction(
  apiKey: string,
  opts: {
    text: string;
    voice?: string;
    language?: string;
    style?: string;
  }
): Promise<{ audio: string; mimeType: string; voice: string; model: string }> {
  const clippedText = String(opts.text || '').trim().slice(0, 1200);
  const voice = resolveTtsVoice(opts.voice);
  const rawLang = String(opts.language || 'id-ID').trim();
  const language = rawLang.startsWith('en') ? 'en-US' : 'id-ID';
  const style =
    String(opts.style || '').trim() ||
    (language === 'id-ID'
      ? 'Ramah, jelas, antusias, seperti instruktur panduan aplikasi'
      : 'Friendly, clear, articulate product guide');

  const { audioAi } = createGeminiClients(apiKey);
  const interaction = await audioAi.interactions.create({
    model: 'gemini-3.8-flash-lite-tts',
    input: [
      {
        type: 'text',
        text: clippedText,
        annotations: [
          {
            type: 'speech_metadata',
            style,
          },
        ],
      },
    ],
    response_format: { type: 'audio' },
    generation_config: {
      speech_config: [
        {
          language,
          voice,
        },
      ],
    },
    store: false,
  });

  const audio = interaction.output_audio;
  if (!audio?.data) {
    throw new Error('Respons audio Gemini kosong.');
  }

  return {
    audio: audio.data,
    mimeType: audio.mime_type || 'audio/wav',
    voice,
    model: 'gemini-3.8-flash-lite-tts',
  };
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export async function readJsonBody(request: Request): Promise<Record<string, any>> {
  try {
    const parsed = await request.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, any>) : {};
  } catch {
    return {};
  }
}

export function extractJsonText(raw: string | undefined): string {
  if (!raw) return '{}';
  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json|javascript|js)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }
  return text;
}

export const COMPONENT_SYSTEM_INSTRUCTION = `You are an expert AQULAS Flow Studio component architect.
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

export const FLOW_SYSTEM_INSTRUCTION = `You are an expert AQULAS Flow Studio automation architect.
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
