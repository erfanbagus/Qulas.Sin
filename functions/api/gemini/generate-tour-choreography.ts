import {
  buildTourChoreographyUserPrompt,
  createSseResponse,
  jsonResponse,
  type PagesContext,
  readJsonBody,
  resolveGeminiApiKey,
  resolveTextModel,
  runGeminiJsonInteraction,
  runGeminiJsonStreamInteraction,
  TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const kind = body?.kind === 'flow' ? 'flow' : 'component';
    const language = String(body?.language || 'id').trim();
    const userRequest = String(body?.prompt || body?.userRequest || '').trim();
    const generatedSummary = body?.generatedSummary || {};
    const palette = Array.isArray(body?.palette) ? body.palette.slice(0, 60) : [];
    const wantsStream = Boolean(body?.stream);
    const apiKey = resolveGeminiApiKey(body?.apiKey, context.env.GEMINI_API_KEY);

    if (!apiKey) {
      return jsonResponse(
        { error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.' },
        401
      );
    }

    const inputPrompt = buildTourChoreographyUserPrompt({
      kind,
      language,
      userRequest,
      generatedSummary,
      palette,
    });
    const model = resolveTextModel(body?.model || 'gemini-helium');

    if (wantsStream) {
      return createSseResponse(async (emit) => {
        const result = await runGeminiJsonStreamInteraction(
          apiKey,
          {
            model,
            systemInstruction: TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION,
            input: inputPrompt,
            thinkingLevel: 'minimal',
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
      systemInstruction: TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION,
      input: inputPrompt,
      thinkingLevel: 'minimal',
    });
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[AI Tour Choreography Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal menyusun koreografi Tour dengan AI.' },
      500
    );
  }
};
