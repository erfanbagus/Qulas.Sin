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

export interface StreamCallbackEvent {
  event: 'status' | 'delta' | 'done' | 'error';
  data: Record<string, any>;
}

export function sseHeaders(): Record<string, string> {
  return {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  };
}

export function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function createSseResponse(
  runner: (emit: (event: StreamCallbackEvent['event'], data: Record<string, any>) => void) => Promise<void>
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const emit = (event: StreamCallbackEvent['event'], data: Record<string, any>) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(formatSseEvent(event, data)));
        } catch {
          closed = true;
        }
      };
      try {
        await runner(emit);
      } catch (err: any) {
        emit('error', { error: err?.message || 'Terjadi kesalahan saat streaming AI.' });
      } finally {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {}
        }
      }
    },
  });
  return new Response(stream, {
    status: 200,
    headers: sseHeaders(),
  });
}

export async function runGeminiJsonStreamInteraction(
  apiKey: string,
  opts: {
    model: string;
    systemInstruction: string;
    input: string;
    thinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  },
  emit: (event: StreamCallbackEvent['event'], data: Record<string, any>) => void
): Promise<{ parsed: any; rawText: string; chunks: number; elapsedMs: number }> {
  const startedAt = Date.now();
  const { ai } = createGeminiClients(apiKey);
  const model = resolveTextModel(opts.model);

  let fullText = '';
  let chunks = 0;

  emit('status', {
    stage: 'connect',
    message: `Menghubungi Gemini (${model}) dalam mode streaming...`,
    elapsedMs: Date.now() - startedAt,
  });

  try {
    const stream = await ai.interactions.create({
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
      stream: true,
      store: false,
    });

    for await (const event of stream as any) {
      if (event?.event_type === 'step.delta' && event?.delta?.type === 'text' && event.delta.text) {
        const piece = String(event.delta.text);
        if (chunks === 0) {
          emit('status', {
            stage: 'streaming',
            message: 'Menerima stream token pertama dari Gemini...',
            elapsedMs: Date.now() - startedAt,
          });
        }
        fullText += piece;
        chunks += 1;
        emit('delta', {
          text: piece,
          chars: fullText.length,
          chunks,
          elapsedMs: Date.now() - startedAt,
        });
      }
    }
  } catch (interactionErr: any) {
    if (fullText.length > 0) throw interactionErr;
    emit('status', {
      stage: 'fallback',
      message: 'Beralih ke stream generateContent Gemini...',
      elapsedMs: Date.now() - startedAt,
    });
    const streamRes = await ai.models.generateContentStream({
      model,
      contents: opts.input,
      config: {
        systemInstruction: opts.systemInstruction,
        responseMimeType: 'application/json',
      },
    });
    for await (const chunk of streamRes as any) {
      const piece = typeof chunk?.text === 'string' ? chunk.text : '';
      if (!piece) continue;
      if (chunks === 0) {
        emit('status', {
          stage: 'streaming',
          message: 'Menerima stream token pertama dari Gemini...',
          elapsedMs: Date.now() - startedAt,
        });
      }
      fullText += piece;
      chunks += 1;
      emit('delta', {
        text: piece,
        chars: fullText.length,
        chunks,
        elapsedMs: Date.now() - startedAt,
      });
    }
  }

  emit('status', {
    stage: 'parse',
    message: `Memvalidasi JSON (${fullText.length} karakter, ${chunks} chunk)...`,
    elapsedMs: Date.now() - startedAt,
  });

  const parsed = JSON.parse(extractJsonText(fullText));
  return {
    parsed,
    rawText: fullText,
    chunks,
    elapsedMs: Date.now() - startedAt,
  };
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

export const COMPONENT_SYSTEM_INSTRUCTION = `You are the Lead Component Architect for 'AQULAS' (Qulas Flow Studio), a flow-based low-code visual engine.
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
- **Flexible pins**: Design the exact \`in\` and \`out\` pins needed by the component — do NOT add pointless dummy pins.
- **Default rule**: Any standard processing or interactive component should include **at least 1 \`in\` pin AND at least 1 \`out\` pin** (e.g. \`port-in\` and \`port-out\`).
- **Exception**: Only omit \`in\` for pure trigger/source components (e.g. Button/Clock with 1+ \`out\` only), and only omit \`out\` for pure display/sink components (e.g. LED/Logger/Debug with 1+ \`in\` only). Never return 0 ports.
- **Port Positioning (aligned to card width)**:
  - Input ports: \`x: -6\` (left edge), \`className: "bg-orange-500"\`.
  - Output ports: match card right edge (\`w-40\`=160px → \`x: 154\`, \`w-44\`=176px → \`x: 170\`, \`w-48\`=192px → \`x: 186\`, \`w-52\`=208px → \`x: 202\`, \`w-56\`=224px → \`x: 218\`), \`className: "bg-teal-500"\`.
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

export const COMPONENT_UPDATE_SYSTEM_INSTRUCTION = `You are the Lead Component Architect for 'AQULAS' (Qulas Flow Studio), a flow-based low-code visual engine.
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
- Return ALL provided components updated in place — keep the EXACT same count and copy each component's \`targetKey\` (and \`id\`) verbatim.
- Preserve existing functionality, fields, and working handlers that the user did NOT ask to remove or change.
- If the user asks to preserve structure, keep existing \`name\`, \`portId\` values, and port \`type\`s unchanged unless explicitly instructed otherwise.
- Keep AQULAS rules strictly:
  - Valid 24x24 Lucide-style SVG \`icon\`.
  - Clean Tailwind CSS with light/dark support (\`bg-white dark:bg-slate-900\`, \`text-slate-800 dark:text-slate-100\`, \`border-slate-200 dark:border-slate-700\`).
  - Input ports at \`x: -6\`; output ports matching card width (\`w-40\`→154, \`w-44\`→170, \`w-48\`→186, \`w-52\`→202, \`w-56\`→218); vertical spacing ≥ 26px.
  - Inline HTML events only: \`onclick="mip4U.global[this.closest('.cmp-ctr').id].METHOD(this)"\`. Never use \`addEventListener\` or \`<script>\` tags inside \`template\`.
  - \`script.main(data, scope, portId)\` is mandatory. Push outputs with \`mip4U.global.executeFlow(scope.id, 'port-out-id', outputData)\` and do NOT double-fire by also returning the value.`;

export function buildComponentUpdateUserPrompt(opts: {
  prompt: string;
  language: string;
  components: any[];
  preserveStructure?: boolean;
}): string {
  const safeList = (Array.isArray(opts.components) ? opts.components : []).slice(0, 20).map((c: any, idx: number) => ({
    targetKey: String(c?.targetKey || c?.id || `item-${idx}`),
    ...(c?.id ? { id: String(c.id) } : {}),
    name: String(c?.name || `Component ${idx + 1}`),
    description: String(c?.description || ''),
    icon: String(c?.icon || ''),
    style: String(c?.style || ''),
    state: c?.state && typeof c.state === 'object' ? c.state : {},
    ports: Array.isArray(c?.ports) ? c.ports : [],
    template: String(c?.template || ''),
    script: c?.script && typeof c.script === 'object' ? c.script : { main: 'function(data, scope, portId) { return data; }' },
  }));
  const langLabel = opts.language === 'id' ? 'Indonesian' : 'English';
  const structureNote = opts.preserveStructure !== false
    ? 'Preserve existing component names, portId values, and port types unless the user explicitly asks to rename or alter them.'
    : 'You may rename components or adjust ports as needed to fulfill the request.';
  return `Preferred language for names/descriptions/summary: ${langLabel}.
Structure rule: ${structureNote}
Total components to update: ${safeList.length}

Existing component(s) JSON:
${JSON.stringify(safeList, null, 2)}

User update instruction:
${opts.prompt}`;
}
