import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { getSecretsStatus, proxyCustomTextCompletion, proxyCustomTts } from './cloudflare/customProvider.ts';
import {
  COMPONENT_SYSTEM_INSTRUCTION,
  extractJsonText,
  FLOW_SYSTEM_INSTRUCTION,
  resolveGeminiApiKey,
  resolveTextModel,
  runGeminiJsonInteraction,
  runGeminiTtsInteraction,
} from './cloudflare/geminiShared.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/gemini/generate-component', async (req, res) => {
    try {
      const mode = String(req.body?.mode || 'component');
      const prompt = String(req.body?.prompt || '').trim();
      const language = String(req.body?.language || 'id').trim();
      if (!prompt && mode !== 'test') {
        return res.status(400).json({ error: 'Prompt tidak boleh kosong.' });
      }
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.',
        });
      }

      const model = resolveTextModel(req.body?.model);
      if (mode === 'test') {
        const parsed = await runGeminiJsonInteraction(apiKey, {
          model,
          systemInstruction: 'Reply strictly with JSON: {"ok":true,"message":"connected"}',
          input: 'Ping',
          thinkingLevel: 'minimal',
        });
        return res.json({ ok: true, model, sample: JSON.stringify(parsed).slice(0, 120) });
      }

      const parsed = await runGeminiJsonInteraction(apiKey, {
        model,
        systemInstruction: COMPONENT_SYSTEM_INSTRUCTION,
        input: `Preferred language for names/descriptions: ${language === 'id' ? 'Indonesian' : 'English'}.\nUser request: ${prompt}`,
        thinkingLevel: 'low',
      });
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
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.',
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

      const parsed = await runGeminiJsonInteraction(apiKey, {
        model: resolveTextModel(req.body?.model),
        systemInstruction: FLOW_SYSTEM_INSTRUCTION,
        input: `Preferred language for title, description, and tourSteps: ${language === 'id' ? 'Indonesian' : 'English'}.\n\nAvailable palette components:\n${JSON.stringify(paletteSummary, null, 2)}\n\nUser request: ${prompt}`,
        thinkingLevel: 'low',
      });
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
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.',
        });
      }

      const parsed = await runGeminiJsonInteraction(apiKey, {
        model: resolveTextModel(req.body?.model || 'gemini-helium'),
        systemInstruction: `Write natural, friendly, concise spoken tour narration scripts (1-2 short sentences per step) for a visual flow editor guide. Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] } with the exact same number of steps as provided.`,
        input: `Language: ${language === 'id' ? 'Indonesian' : 'English'}\nComponent: ${componentName}\nDescription: ${description}\nRecorded actions:\n${JSON.stringify(steps, null, 2)}`,
        thinkingLevel: 'minimal',
      });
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
      const apiKey = resolveGeminiApiKey(req.body?.apiKey, process.env.GEMINI_API_KEY);
      if (!apiKey) {
        return res.status(401).json({
          error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.',
        });
      }

      const result = await runGeminiTtsInteraction(apiKey, {
        text,
        voice: req.body?.voice,
        language: req.body?.language,
        style: req.body?.style,
      });
      return res.json(result);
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
          apiKey: provider.apiKey || req.body?.apiKey || '',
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
          apiKey: provider.apiKey || req.body?.apiKey || '',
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
