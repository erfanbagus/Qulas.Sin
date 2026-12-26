import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import { getSecretsStatus, proxyCustomTextCompletion, proxyCustomTts } from './cloudflare/customProvider.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Audio transcription and TTS require v1beta (SDK 3.0+ defaults to v1).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const ALLOWED_TEXT_MODELS = new Set([
  'gemini-helium',
  'gemini-3.5-flash-lite',
  'gemini-4-hydrogen',
]);
const ALLOWED_TTS_VOICES = new Set(['Kore', 'Puck', 'Charon', 'Fenrir', 'Zephyr']);

function resolveTextModel(raw: unknown): string {
  const name = String(raw || '').trim();
  return ALLOWED_TEXT_MODELS.has(name) ? name : 'gemini-helium';
}

function resolveTtsVoice(raw: unknown): string {
  const voice = String(raw || '').trim();
  return ALLOWED_TTS_VOICES.has(voice) ? voice : 'Kore';
}

const COMPONENT_SYSTEM_INSTRUCTION = `You are an expert AQULAS Flow Studio component architect.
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

const FLOW_SYSTEM_INSTRUCTION = `You are an expert AQULAS Flow Studio automation architect.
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

function extractJsonText(raw: string | undefined): string {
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

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/gemini/generate-component', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt || '').trim();
      const language = String(req.body?.language || 'id').trim();
      if (!prompt) {
        return res.status(400).json({ error: 'Prompt tidak boleh kosong.' });
      }
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY belum dikonfigurasi di Settings > Secrets.',
        });
      }

      const model = resolveTextModel(req.body?.model);
      const interaction = await ai.interactions.create({
        model,
        system_instruction: COMPONENT_SYSTEM_INSTRUCTION,
        input: `Preferred language for names/descriptions: ${language === 'id' ? 'Indonesian' : 'English'}.\nUser request: ${prompt}`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
        },
        generation_config: {
          thinking_level: 'low',
        },
        store: false,
      });

      const raw = extractJsonText(interaction.output_text);
      const parsed = JSON.parse(raw);
      return res.json(parsed);
    } catch (error: any) {
      console.error('[AI Component Error]', error);
      return res.status(500).json({
        error: error?.message || 'Gagal menghasilkan komponen dengan AI.',
      });
    }
  });

  app.post('/api/gemini/generate-flow', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt || '').trim();
      const palette = Array.isArray(req.body?.palette) ? req.body.palette.slice(0, 80) : [];
      const language = String(req.body?.language || 'id').trim();
      if (!prompt) {
        return res.status(400).json({ error: 'Deskripsi flow tidak boleh kosong.' });
      }
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY belum dikonfigurasi di Settings > Secrets.',
        });
      }

      const paletteSummary = palette
        .map((c: any) => ({
          id: c.id,
          name: c.name,
          ports: Array.isArray(c.ports)
            ? c.ports.map((p: any, idx: number) => ({
                portId: p.portId || `port-${idx}`,
                type: p.type,
              }))
            : [],
          stateKeys: c.state && typeof c.state === 'object' ? Object.keys(c.state) : [],
        }));

      const model = resolveTextModel(req.body?.model);
      const interaction = await ai.interactions.create({
        model,
        system_instruction: FLOW_SYSTEM_INSTRUCTION,
        input: `Preferred language for title, description, and tourSteps: ${language === 'id' ? 'Indonesian' : 'English'}.\n\nAvailable palette components:\n${JSON.stringify(paletteSummary, null, 2)}\n\nUser request: ${prompt}`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
        },
        generation_config: {
          thinking_level: 'low',
        },
        store: false,
      });

      const raw = extractJsonText(interaction.output_text);
      const parsed = JSON.parse(raw);
      return res.json(parsed);
    } catch (error: any) {
      console.error('[AI Flow Error]', error);
      return res.status(500).json({
        error: error?.message || 'Gagal menghasilkan flow dengan AI.',
      });
    }
  });

  app.post('/api/gemini/generate-tour-script', async (req, res) => {
    try {
      const componentName = String(req.body?.componentName || '').trim();
      const description = String(req.body?.description || '').trim();
      const steps = Array.isArray(req.body?.steps) ? req.body.steps.slice(0, 30) : [];
      const language = String(req.body?.language || 'id').trim();
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY belum dikonfigurasi di Settings > Secrets.',
        });
      }

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: `Write natural, friendly, concise spoken tour narration scripts (1-2 short sentences per step) for a visual flow editor guide. Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] } with the exact same number of steps as provided.`,
        input: `Language: ${language === 'id' ? 'Indonesian' : 'English'}\nComponent: ${componentName}\nDescription: ${description}\nRecorded actions:\n${JSON.stringify(steps, null, 2)}`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
        },
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
      });

      const raw = extractJsonText(interaction.output_text);
      const parsed = JSON.parse(raw);
      return res.json(parsed);
    } catch (error: any) {
      console.error('[AI Tour Script Error]', error);
      return res.status(500).json({
        error: error?.message || 'Gagal membuat naskah tour.',
      });
    }
  });

  app.post('/api/gemini/tts', async (req, res) => {
    try {
      const text = String(req.body?.text || '').trim();
      if (!text) {
        return res.status(400).json({ error: 'Teks TTS tidak boleh kosong.' });
      }
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY belum dikonfigurasi di Settings > Secrets.',
        });
      }

      const clippedText = text.slice(0, 1200);
      const voice = resolveTtsVoice(req.body?.voice);
      const rawLang = String(req.body?.language || 'id-ID').trim();
      const language = rawLang.startsWith('en') ? 'en-US' : 'id-ID';
      const style =
        String(req.body?.style || '').trim() ||
        (language === 'id-ID'
          ? 'Ramah, jelas, antusias, seperti instruktur panduan aplikasi'
          : 'Friendly, clear, articulate product guide');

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
        return res.status(502).json({
          error: 'Respons audio Gemini kosong.',
        });
      }

      return res.json({
        audio: audio.data,
        mimeType: audio.mime_type || 'audio/wav',
        voice,
        model: 'gemini-3.8-flash-lite-tts',
      });
    } catch (error: any) {
      console.error('[AI TTS Error]', error);
      return res.status(500).json({
        error: error?.message || 'Gagal menghasilkan suara Gemini TTS.',
      });
    }
  });

  app.get('/api/ai/secrets-status', (req, res) => {
    const rawKeys = String(req.query?.keys || '');
    const extra = rawKeys
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    return res.json({ secrets: getSecretsStatus(process.env, extra) });
  });

  app.post('/api/ai/custom-text', async (req, res) => {
    try {
      const mode = String(req.body?.mode || 'component');
      const prompt = String(req.body?.prompt || '').trim();
      const language = String(req.body?.language || 'id').trim();
      const provider = req.body?.provider || {};

      if (!prompt && mode !== 'test') {
        return res.status(400).json({ error: 'Prompt tidak boleh kosong.' });
      }

      let systemInstruction = COMPONENT_SYSTEM_INSTRUCTION;
      let userPrompt = `Preferred language: ${language === 'id' ? 'Indonesian' : 'English'}.\nUser request: ${prompt}`;

      if (mode === 'test') {
        systemInstruction = 'Reply strictly with JSON: {"ok":true,"message":"connected"}';
        userPrompt = 'Ping';
      } else if (mode === 'flow') {
        const palette = Array.isArray(req.body?.palette) ? req.body.palette.slice(0, 80) : [];
        const paletteSummary = palette.map((c: any) => ({
          id: c.id,
          name: c.name,
          ports: Array.isArray(c.ports)
            ? c.ports.map((p: any, idx: number) => ({ portId: p.portId || `port-${idx}`, type: p.type }))
            : [],
          stateKeys: c.state && typeof c.state === 'object' ? Object.keys(c.state) : [],
        }));
        systemInstruction = FLOW_SYSTEM_INSTRUCTION;
        userPrompt = `Preferred language for title, description, and tourSteps: ${language === 'id' ? 'Indonesian' : 'English'}.\n\nAvailable palette components:\n${JSON.stringify(paletteSummary, null, 2)}\n\nUser request: ${prompt}`;
      } else if (mode === 'tour_script') {
        systemInstruction = 'Write natural, friendly, concise spoken tour narration scripts (1-2 short sentences per step). Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] }.';
        userPrompt = `Language: ${language === 'id' ? 'Indonesian' : 'English'}\nComponent: ${req.body?.componentName || ''}\nDescription: ${req.body?.description || ''}\nRecorded actions:\n${JSON.stringify(req.body?.steps || [], null, 2)}`;
      }

      const allowLocalhost = process.env.NODE_ENV !== 'production';
      const result = await proxyCustomTextCompletion(
        {
          baseUrl: provider.baseUrl,
          endpointPath: provider.endpointPath || '/chat/completions',
          model: provider.model,
          secretEnvName: provider.secretEnvName || '',
          systemInstruction,
          userPrompt,
          temperature: typeof provider.temperature === 'number' ? provider.temperature : 0.6,
          extraBody: provider.extraBody,
          authHeader: provider.authHeader,
          authPrefix: provider.authPrefix,
        },
        process.env,
        allowLocalhost
      );

      if (result.status !== 200) {
        return res.status(result.status).json(result.body);
      }

      if (mode === 'test') {
        return res.json({ ok: true, model: result.body.rawModel, sample: String(result.body.text || '').slice(0, 120) });
      }

      const parsed = JSON.parse(extractJsonText(result.body.text));
      return res.json(parsed);
    } catch (error: any) {
      console.error('[Custom AI Text Error]', error);
      return res.status(500).json({ error: error?.message || 'Gagal memproses respons JSON dari provider.' });
    }
  });

  app.post('/api/ai/custom-tts', async (req, res) => {
    try {
      const provider = req.body?.provider || {};
      const allowLocalhost = process.env.NODE_ENV !== 'production';
      const result = await proxyCustomTts(
        {
          baseUrl: provider.baseUrl,
          endpointPath: provider.endpointPath || '/audio/speech',
          model: provider.model,
          voice: req.body?.voice || provider.voice,
          text: req.body?.text,
          language: req.body?.language || provider.language,
          speed: typeof req.body?.speed === 'number' ? req.body.speed : provider.speed,
          responseFormat: provider.responseFormat || 'mp3',
          secretEnvName: provider.secretEnvName || '',
          extraBody: provider.extraBody,
          authHeader: provider.authHeader,
          authPrefix: provider.authPrefix,
        },
        process.env,
        allowLocalhost
      );
      return res.status(result.status).json(result.body);
    } catch (error: any) {
      console.error('[Custom AI TTS Error]', error);
      return res.status(500).json({ error: error?.message || 'Gagal menghasilkan suara dari provider TTS.' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
        watch: process.env.DISABLE_HMR === 'true' ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`AQULAS Flow Studio running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
