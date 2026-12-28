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

**RULE A: PROMPT-TRUE, EXPRESSIVE SILHOUETTES & ORNAMENTS (NEVER BOXY OR COOKIE-CUTTER)**
- **Deeply match the user's exact aesthetic, mood, theme, and personality** BEFORE writing a single Tailwind class! Do NOT default to a stiff rectangular white/gray/indigo card!
  - **Cute / Kawaii / Pastel / Imut / Lucu**: **NEVER make a plain rectangular box!** Craft a genuinely adorable, characterful silhouette using \`overflow-visible\` on the outer wrapper:
    - **Protruding curved ornaments**: add cute inline SVG or CSS **cat/bear/bunny ears, a pastel ribbon bow, scalloped cloud canopy, floating sparkles/hearts, or cozy blush cheeks** peeking out above/beside the body (e.g. \`relative overflow-visible\`, ears/bow positioned with \`-top-5 left-1/2 -translate-x-1/2\` or \`absolute -top-3.5 left-5\`)!
    - **Soft bubbly silhouette & candy depth**: \`rounded-[32px]\`, thick glossy border (\`border-[3px] border-pink-200 dark:border-pink-400/50\`), layered warm pastel gradient (\`bg-gradient-to-b from-pink-100 via-rose-50 to-amber-50\`), playful 3D bottom lip shadow (\`shadow-[0_9px_0_#f9a8d4,0_16px_28px_rgba(244,114,182,0.28)]\`).
    - **Curved inset screen & glossy shine**: display inside a pill/super-ellipse window (\`rounded-[22px]\`) with subtle specular shine highlight arc, tiny cute face/mascot indicator that reacts when buttons are pressed or data arrives!
    - **Squishy tactile 3D keys**: rounded-full / \`rounded-2xl\` candy buttons with 3D bevel (\`shadow-[0_3px_0_#f472b6] active:translate-y-[2px] active:shadow-none transition-all\`), distinct soft pastel colors for operators/clear/equals!
    - Add custom playful CSS \`@keyframes\` in \`style\` (e.g., gentle wiggle/float for ears/bow, happy pop bounce on result/receive, sparkle twinkle) using unique component-prefixed class names.
  - **Retro / Pixel / Arcade / Cyberpunk / Neon**: sculpted arcade bezel, corner chamfers, glowing neon strips, CRT/OLED monospace readout, tactile micro-switch keys.
  - **Glass / iOS / Apple / Minimalist**: translucent frosted surfaces (\`backdrop-blur-md bg-white/80 dark:bg-slate-900/80\`), razor-thin hairline borders, luminous ambient tint, airy spacing.
  - **Hardware / Audio / IoT / Synth / Telemetry**: matte anodized chassis, physical corner screws/knobs, subtle pulsing status LEDs, segmented switches, crisp \`tabular-nums\` readouts.
  - **Nature / Organic / Cafe / Cozy**: cream/sage/terracotta tones, organic blob/arch curves (\`rounded-t-[36px] rounded-b-[20px]\`), decorative leaf/wave SVG accents.
  - **Pop / Brutalist / Comic**: thick ink borders (\`border-[3px] border-slate-900\`), hard offset shadows (\`shadow-[5px_5px_0_#0f172a]\`), bold sticker badges.
  - Support light & dark mode harmoniously with crisp readable contrast!
- **ANTI-COPY RULE**: Do **NOT** copy the visual layout, colors, width, or \`⚙ openSettings\` button from the Golden Example! The Golden Example ONLY demonstrates AQULAS technical mechanics. Design every silhouette, ornament, palette, size, button, and animation 100% tailored to the user's prompt!
- **Settings / Detail Modal Pattern (ONLY WHEN TRULY NEEDED)**:
  - Do **NOT** add a \`⚙\` settings button to self-contained widgets like calculators, clocks, buttons, dice, timers, or toggles!
  - ONLY use \`openNodeModal\` when the component genuinely needs secondary/hidden configuration (e.g., API URL/headers, filter threshold/rules, regex, webhook payload template) that would clutter the canvas card.
  - Pattern:
    \`mip4U.global.openNodeModal({ nodeId: this.id, title: 'Pengaturan', subtitle: '...', html: '...' })\`
  - Inside modal \`html\`, **ALWAYS wire modal buttons using**:
    \`onclick="mip4U.global.callActiveModalNode('saveSettings', this)"\`
    (zero quote-escaping or nodeId interpolation issues!) and close via \`mip4U.global.closeNodeModal()\`.
  - Always escape dynamic user values before putting them into modal HTML strings.
- Use a valid 24x24 Lucide-style SVG for \`icon\`.

**RULE B: SMART PORT DIRECTION, COUNT & [LETTER][NUMBER] LABELS**
- **ONLY add ports the component genuinely needs** — NEVER add useless dummy ports!
  - **Pure trigger / source** (e.g., Button, Test Trigger, Clock, Manual Input, Random Generator): **ONLY \`out\` port(s)**.
  - **Pure display / sink** (e.g., Debug, LED, Chart, Toast, Logger, Viewer): **ONLY \`in\` port(s)**.
  - **Interactive tool / processor / router** (e.g., Calculator, Counter, Filter, HTTP, Formatter, AI Node): **match real data flow** (e.g., Calculator = \`I1\` optional input + \`O1\` computed result; If/Else = \`I1\` + \`O1\` true + \`O2\` false; Math Add = \`I1\`, \`I2\` + \`O1\`).
  - Never return 0 ports.
- **Port label badge (\`[LETTER][NUMBER]\`) — MANDATORY on EVERY port**:
  - Format: 1 uppercase letter + 1–2 digits (\`I1\`, \`I2\`, \`O1\`, \`O2\`, or semantic \`R1\`, \`T1\`, \`F1\`).
  - Include a brief \`description\` on every port so hover tooltips and Tours clearly explain what each pin does.
- **Port Positioning (aligned to exact card width)**:
  - Input ports: \`x: -6\` (left edge), \`className: "bg-orange-500"\` (or theme-harmonious accent like \`bg-rose-400\` / \`bg-pink-400\`).
  - Output ports: match card right edge (\`w-36\`=138, \`w-40\`=154, \`w-44\`=170, \`w-48\`=186, \`w-52\`=202, \`w-56\`=218, \`w-60\`=234, \`w-64\`=250), \`className: "bg-teal-500"\` (or harmonious theme accent).
  - Space multiple ports vertically by at least 28px (e.g., \`y: 34, 64, 94\`) so port badges never overlap.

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
  - Implement **REAL, COMPLETE functionality** matching the user's request — never half-baked stubs!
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
  - Emit clean, predictable values that downstream nodes (like \`Debug\`, \`LED\`, \`Formatter\`, or another \`Calculator\`) immediately understand — e.g. numbers as real JS numbers (not decorative strings with emojis!).
  - Always use unique component-prefixed CSS class names inside \`style\` (e.g. \`.kcalc-pop\`, \`.kcalc-ear-wiggle\`) so multiple components never clash!

### 3. GOLDEN EXAMPLE (technical mechanics reference ONLY — DO NOT copy its visual style!)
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
- For any new customComponents: design bespoke, prompt-matched Tailwind UI (NEVER stiff generic Bootstrap boxes; cute/pastel/retro/glass/hardware matched to request!), include ONLY needed ports (trigger=out only, display=in only, processor=in+out), give every port a [LETTER][NUMBER] label (I1, I2, O1, O2) + description, and ONLY add mip4U.global.openNodeModal(...) when hidden settings are genuinely needed (wire modal buttons via mip4U.global.callActiveModalNode('saveSettings', this)).
- Every method referenced in template onclick/onchange MUST exist as a valid "function(...) { ... }" string inside script!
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

export const TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION = `You are the Senior Tour Director & Interactive Choreographer for 'AQULAS' (Qulas Flow Studio), a visual flow-based low-code engine.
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
1. \`add_node\` — Spawns a component onto the canvas with animated ghost cursor.
   Fields: \`nodeRef\` (short alias like \`"n1"\`, \`"src1"\`, \`"dbg1"\`, \`"dst1"\`), \`componentId\` (EXACT id or name), \`x\`, \`y\` (neat left-to-right coords: src x=80, main x=310, dst/dbg x=570, y=140), optional \`initialValue\` / \`initialChecked\`.
2. \`connect\` — Animates dragging a wire from an output port to an input port.
   Fields: \`sourceRef\`, \`sourcePort\` (exact portId OR label like \`"O1"\`), \`targetRef\`, \`targetPort\` (exact portId OR label like \`"I1"\`). NEVER connect in-to-in or out-to-out!
3. \`set_value\` — Types a real test value into an input field inside a node and triggers input/change.
   Fields: \`nodeRef\`, \`value\`, optional \`selector\`, optional \`resultRef\` (e.g., \`"dbg1"\` to observe live output!).
4. \`click_node\` — Moves cursor to a SPECIFIC button/control inside a node, clicks it, and lets data flow!
   Fields: \`nodeRef\`, optional \`buttonText\` (EXACT visible text of the button, e.g., \`"7"\`, \`"+"\`, \`"="\`, \`"Send"\`, \`"⚙"\` — CRITICAL for calculators or multi-button widgets!), optional \`selector\` (e.g. \`"#btn-eq"\`), optional \`payload\`, optional \`portId\`, optional \`resultRef\` (nodeRef to observe the live result!).
5. \`execute\` — Runs a node directly with a test payload and observes output on \`resultRef\`.
   Fields: \`nodeRef\`, optional \`payload\`, optional \`portId\`, optional \`resultRef\`.
6. \`spotlight\` — Smoothly focuses and highlights a node while explaining or observing its output/behavior.
   Fields: \`nodeRef\`, optional \`resultRef\`.
7. \`disconnect\` — Smoothly detaches a specific wire between two nodes (great before rewiring to another node!).
   Fields: \`sourceRef\`, \`sourcePort\`, \`targetRef\`, \`targetPort\`.
8. \`remove_node\` — Smoothly removes a temporary node (automatically detaches all its wires!) — IDEAL when adding \`debug-component\` temporarily just to inspect/check an output, then removing it and reconnecting to a real destination component!
   Fields: \`nodeRef\`.
9. \`open_modal\` / \`close_modal\` — Only if the component truly has a settings modal button (\`openSettings\`).
   Fields: \`nodeRef\`.

### CHOREOGRAPHY RULES (SMART & OBSERVATIONAL)
- Produce **6 to 11 crisp, realistic, runnable steps** in the exact execution order a real instructor would demonstrate on screen!
- **For a COMPONENT tour**:
  1. Start by spawning the newly generated component (\`add_node\`, \`nodeRef: "main1"\`, x: 300, y: 120) and briefly explaining its purpose, visual features, and ports (\`I1\`, \`O1\`, etc.).
  2. If the component has an **input port**, spawn a suitable source node from the palette (e.g., \`button-component\` or text/input node if available) on the left (x: 60, y: 140) and \`connect\` its \`out\` port to the component's \`in\` port (\`I1\`).
  3. If the component has an **output port**, spawn a temporary \`debug-component\` (\`nodeRef: "dbg1"\`, x: 560, y: 140) and \`connect\` the component's \`out\` port (\`O1\`) to \`dbg1\` (\`port-0\`) to inspect live output!
  4. **Actually interact & execute step-by-step!** For interactive widgets (like a calculator), click real buttons sequentially using \`buttonText\` (e.g., click \`"2"\`, \`"+"\`, \`"3"\`, \`"="\`) and observe the result on \`resultRef: "dbg1"\`!
  5. **Temporary debug cleanup & rewiring (when output exists!)**: Once the user has observed the output on \`dbg1\`, use \`remove_node\` on \`"dbg1"\` to show how a temporary debug node can be cleaned up cleanly once checking is done! (And if another meaningful output/display component exists in the palette, you may spawn it and \`connect\` \`O1\` to it — otherwise conclude with a \`spotlight\` on \`"main1"\`!)
  6. Never reference a \`nodeRef\` after removing it with \`remove_node\`, and never reference a \`componentId\` that doesn't exist in the provided target or palette!
- **For a FLOW tour**:
  - Walk through the ALREADY-PLACED flow nodes by using their EXACT \`id\`s as \`nodeRef\` (do NOT re-spawn nodes that already exist in \`flow.nodes\`, EXCEPT if you want to spawn a temporary \`debug-component\` with a fresh alias like \`"tmp-dbg"\` to inspect an intermediate node's output, connect it, execute/observe \`resultRef: "tmp-dbg"\`, then \`remove_node\` \`"tmp-dbg"\` and keep or re-confirm the real downstream connection!).
  - Explicitly reference port badges (\`O1 → I1\`), exact button labels, and expected live output in every narration!
- Write warm, natural, concise Indonesian or English narration (1–2 sentences per step) matching the requested language — ready to be spoken aloud by TTS!`;

export function buildTourChoreographyUserPrompt(opts: {
  kind: 'component' | 'flow';
  language: string;
  userRequest: string;
  generatedSummary: any;
  palette: any[];
}): string {
  const langLabel = opts.language === 'id' ? 'Indonesian (language code: "id-ID")' : 'English (language code: "en-US")';
  return `Tour language: ${langLabel}.
Tour kind: ${opts.kind}.
Original user request: ${opts.userRequest || '(none)'}

Generated ${opts.kind === 'flow' ? 'FLOW' : 'COMPONENT(S)'} to observe carefully (exact ids, ports, labels, buttons, methods, state):
${JSON.stringify(opts.generatedSummary, null, 2)}

Available palette components (you may use these exact IDs for helper triggers/debug/destinations):
${JSON.stringify(opts.palette, null, 2)}

Create the complete, runnable, step-by-step interactive Tour choreography JSON now.`;
}

