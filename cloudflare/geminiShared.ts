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

export function buildTourPromptAddendum(includeTour: boolean, language: string, kind: 'component' | 'flow'): string {
  if (!includeTour) {
    return kind === 'flow'
      ? '\nAuto-Tour: disabled. You may return an empty "tourSteps": [].'
      : '\nAuto-Tour: disabled. Omit the "tour" field.';
  }
  const langLabel = language === 'id' ? 'Indonesian' : 'English';
  if (kind === 'component') {
    return `\nAuto-Tour: ENABLED (language: ${langLabel}).
You MUST also include a "tour" object on the primary component (and in the top-level JSON if helpful) that clearly guides the user step-by-step:
"tour": {
  "title": "Short title",
  "language": "${language === 'id' ? 'id-ID' : 'en-US'}",
  "description": "What this guide teaches",
  "steps": [
    { "title": "Step title", "narration": "Clear 1-2 sentence explanation explicitly mentioning port badges like I1, O1, buttons, and the Settings modal if present.", "action": "spotlight" }
  ]
}
Include 3-5 concise steps covering: (1) purpose of the component, (2) exact role of EVERY port badge (I1, I2, O1, O2, etc.), (3) how to click/trigger or open the Settings modal, and (4) expected output flow.`;
  }
  return `\nAuto-Tour: ENABLED (language: ${langLabel}).
You MUST generate 3-6 rich, natural "tourSteps" explaining the flow end-to-end, referencing exact nodeIds AND port badge labels (e.g. "sambungkan O1 ke I1") so the user understands how data flows across every node and how to test/configure each component (including any settings modal).`;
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

**RULE A: FLEXIBLE, MODERN TAILWIND CSS (NOT RIGID BOOTSTRAP)**
- Express creative, domain-matched Tailwind styling inside \`template\` — do NOT force every component into the exact same stiff indigo header rectangle!
  - Trigger/Button: sleek pill or gradient capsule card with glowing accent.
  - Sensor/Display/Monitor: clean dark glass or crisp minimalist telemetry layout with \`tabular-nums\`.
  - Processor/Router/Filter: airy modern card with subtle border/ring, concise icon badge, and clean status chip.
  - Always support both light & dark modes harmoniously (\`bg-white/95 dark:bg-slate-900/95\`, \`border-slate-200/80 dark:border-slate-700/80\`).
- Keep the canvas card **ultra-clean & compact**. Do NOT cram long forms, tables, or 5+ settings directly onto the card!
- **Settings / Detail Modal Pattern (when helpful)**:
  - Whenever a component has multiple parameters, rules, API URLs, filters, templates, or rich output inspection, keep only the summary/status + quick action button on the canvas card, and add a sleek **⚙** button that calls:
    \`mip4U.global.openNodeModal({ nodeId: this.id, title: 'Pengaturan', subtitle: '...', html: '...' })\`
  - Inside modal \`html\`, wire buttons/inputs with \`mip4U.global['\${this.id}'].saveSettings(this)\` (or \`this.closest('.cmp-ctr').id\` — \`openNodeModal\` auto-rewrites it too) and close via \`mip4U.global.closeNodeModal()\`.
  - Always escape dynamic user values before putting them into modal HTML strings.
- Use a valid 24x24 Lucide-style SVG for \`icon\`.

**RULE B: SMART PORT DIRECTION, COUNT & [LETTER][NUMBER] LABELS**
- **ONLY add ports the component genuinely needs** — NEVER add useless dummy ports!
  - **Pure trigger / source** (e.g., Button, Test Trigger, Clock, Manual Input, Random Generator): **ONLY \`out\` port(s)** (no \`in\` port unless it also needs an external trigger/reset!).
  - **Pure display / sink** (e.g., Debug, LED, Chart, Toast, Logger, Viewer): **ONLY \`in\` port(s)** (no \`out\` port unless it explicitly forwards events!).
  - **Middle processor / transformer / router / interactive logic** (e.g., Counter, Filter, HTTP, Formatter, Switch-with-Input, AI Node): **BOTH \`in\` and \`out\` port(s)** matched to the actual data flow & branches (e.g., If/Else -> 1 \`in\` + 2 \`out\` for true/false; Math Add -> 2 \`in\` + 1 \`out\`).
  - Never return 0 ports.
- **Port label badge (\`[LETTER][NUMBER]\`) — MANDATORY on EVERY port**:
  - Format: exactly 1 uppercase letter + 1–2 digits: e.g. \`I1\`, \`I2\` for inputs, \`O1\`, \`O2\` for outputs (or semantic like \`R1\` reset, \`T1\` true, \`F1\` false).
  - Include a brief \`description\` on every port so hover tooltips and Tours clearly explain what \`I1\`, \`O1\`, etc. do.
- **Port Positioning (aligned to card width)**:
  - Input ports: \`x: -6\` (left edge), \`className: "bg-orange-500"\` (or \`bg-rose-500\` for reset/error).
  - Output ports: match card right edge (\`w-36\`=138, \`w-40\`=154, \`w-44\`=170, \`w-48\`=186, \`w-52\`=202, \`w-56\`=218), \`className: "bg-teal-500"\` (or \`bg-emerald-500\` / \`bg-amber-500\` for branches).
  - Space multiple ports vertically by at least 28px (e.g., \`y: 34, 64, 94\`) so port badges never overlap.

**RULE C: CLICKABLE INTERACTIVE EVENTS**
- AQULAS does NOT support \`addEventListener\` or \`<script>\` tags inside \`template\`.
- ALL buttons, toggles, sliders, selects, inputs, and clickable controls MUST use inline HTML attributes calling the node instance:
  - Pattern: \`onclick="mip4U.global[this.closest('.cmp-ctr').id].YOUR_METHOD(this)"\`
  - Same for \`onchange\`, \`oninput\`, \`onkeydown\`, etc.
- Inside custom event methods (\`function(el) { ... }\`):
  - \`this\` is the node scope object (NOT a DOM element). Always use \`this.id\`, \`this.state\`, and \`this.element\`. NEVER call \`this.closest('.cmp-ctr')\` or unguarded \`el.closest('.cmp-ctr').id\` inside a script method, and never replace an ancestor's \`innerHTML\` before reading attributes from \`el\`.
  - Update DOM safely (check element exists before writing \`innerText\`/\`value\`).
  - Push output downstream using: \`mip4U.global.executeFlow(this.id, 'port-out', outputData)\`.

**RULE D: SMART, DEFENSIVE SCRIPT & FLOW LOGIC**
- \`script.main(data, scope, portId)\` is MANDATORY.
  - Handle incoming data cleanly by checking \`portId\` when there are multiple input pins (e.g. \`if (portId === 'port-reset') { ... }\`).
  - Guard DOM lookups with null checks (\`const el = scope.element?.querySelector('#display'); if (el) el.innerText = ...;\`).
  - Handle edge cases cleanly (null/undefined, string vs number vs object payloads, invalid JSON, empty input).
  - Push output with \`mip4U.global.executeFlow(scope.id, 'port-out-id', outputData)\` and DO NOT also return a value from \`main\` (returning + calling executeFlow would double-fire outputs).
  - For pure sink/display components with 0 output ports, update DOM and state without calling \`executeFlow\`.
  - Never leave placeholder code like \`return data;\` when the component is supposed to transform, display, filter, toggle, configure, or emit events.

### 3. GOLDEN EXAMPLE (clean card + modal settings + smart ports + labels)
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
        "openSettings": "function(el) { const id = this.id; const thr = Number(this.state.threshold) || 0; const html = '<div class=\\"space-y-3\\"><label class=\\"block text-xs font-semibold\\">Batas Minimum (Threshold)</label><input id=\\"qs-thr-inp\\" type=\\"number\\" value=\\"' + thr + '\\" class=\\"w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm\\"/><div class=\\"flex justify-end gap-2\\"><button type=\\"button\\" class=\\"px-3 py-1.5 text-xs rounded-lg bg-slate-200 dark:bg-slate-700\\" onclick=\\"mip4U.global.closeNodeModal()\\">Batal</button><button type=\\"button\\" class=\\"px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-sky-600 text-white\\" onclick=\\"mip4U.global[\\u0027' + id + '\\u0027].saveSettings(this)\\">Simpan</button></div></div>'; mip4U.global.openNodeModal({ nodeId: id, title: 'Pengaturan Threshold', subtitle: 'Atur nilai batas penyaringan O1 / O2', html: html }); }",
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
- For any new customComponents: use flexible modern Tailwind (no rigid Bootstrap boxes), include ONLY needed ports (trigger=out only, display=in only, processor=in+out), give every port a [LETTER][NUMBER] label (I1, I2, O1, O2) + description, and use mip4U.global.openNodeModal(...) when a component needs settings without cluttering its card.
- Inside custom script methods always use this.id / this.state / this.element (never this.closest('.cmp-ctr').id).
- Only connect an 'out' port to an 'in' port! Never connect in-to-in or out-to-out.
- Lay out nodes neatly from left to right with ~260px horizontal spacing and ~150px vertical spacing so wires are crisp and non-overlapping.
- Start x at 80 and y at 100.
- Generate helpful tourSteps referencing node roles AND port badge labels (I1, O1, etc.) in the same language as the user's prompt.`;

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
