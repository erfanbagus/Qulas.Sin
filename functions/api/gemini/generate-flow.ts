import {
  buildTourPromptAddendum,
  createSseResponse,
  FLOW_SYSTEM_INSTRUCTION,
  jsonResponse,
  type PagesContext,
  readJsonBody,
  resolveGeminiApiKey,
  resolveTextModel,
  runGeminiJsonInteraction,
  runGeminiJsonStreamInteraction,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const prompt = String(body?.prompt || '').trim();
    const palette = Array.isArray(body?.palette) ? body.palette.slice(0, 80) : [];
    const language = String(body?.language || 'id').trim();
    const wantsStream = Boolean(body?.stream);
    if (!prompt) {
      return jsonResponse({ error: 'Deskripsi flow tidak boleh kosong.' }, 400);
    }
    const apiKey = resolveGeminiApiKey(body?.apiKey, context.env.GEMINI_API_KEY);
    if (!apiKey) {
      return jsonResponse(
        { error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.' },
        401
      );
    }

    const paletteSummary = palette.map((c: any) => ({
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

    const includeTour = body?.includeTour !== false;
    const model = resolveTextModel(body?.model);
    const inputPrompt = `Preferred language for title, description, and tourSteps: ${language === 'id' ? 'Indonesian' : 'English'}.${buildTourPromptAddendum(includeTour, language, 'flow')}\n\nAvailable palette components:\n${JSON.stringify(paletteSummary, null, 2)}\n\nUser request: ${prompt}`;

    if (wantsStream) {
      return createSseResponse(async (emit) => {
        const result = await runGeminiJsonStreamInteraction(
          apiKey,
          {
            model,
            systemInstruction: FLOW_SYSTEM_INSTRUCTION,
            input: inputPrompt,
            thinkingLevel: 'low',
          },
          emit
        );
        emit('done', {
          data: result.parsed,
          chars: result.rawText.length,
          chunks: result.chunks,
          elapsedMs: result.elapsedMs,
        });
      });
    }

    const parsed = await runGeminiJsonInteraction(apiKey, {
      model,
      systemInstruction: FLOW_SYSTEM_INSTRUCTION,
      input: inputPrompt,
      thinkingLevel: 'low',
    });
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[AI Flow Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal menghasilkan flow dengan AI.' },
      500
    );
  }
};
