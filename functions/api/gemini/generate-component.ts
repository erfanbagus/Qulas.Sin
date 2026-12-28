import {
  buildComponentUpdateUserPrompt,
  buildTourPromptAddendum,
  COMPONENT_SYSTEM_INSTRUCTION,
  COMPONENT_UPDATE_SYSTEM_INSTRUCTION,
  createSseResponse,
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
    const mode = String(body?.mode || 'component');
    const prompt = String(body?.prompt || '').trim();
    const language = String(body?.language || 'id').trim();
    const wantsStream = Boolean(body?.stream) && mode !== 'test';
    if (!prompt && mode !== 'test') {
      return jsonResponse({ error: 'Prompt tidak boleh kosong.' }, 400);
    }
    const apiKey = resolveGeminiApiKey(body?.apiKey, context.env.GEMINI_API_KEY);
    if (!apiKey) {
      return jsonResponse(
        { error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.' },
        401
      );
    }

    const model = resolveTextModel(body?.model);
    if (mode === 'test') {
      const parsed = await runGeminiJsonInteraction(apiKey, {
        model,
        systemInstruction: 'Reply strictly with JSON: {"ok":true,"message":"connected"}',
        input: 'Ping',
        thinkingLevel: 'minimal',
      });
      return jsonResponse({ ok: true, model, sample: JSON.stringify(parsed).slice(0, 120) });
    }

    const isUpdate = mode === 'update_component';
    if (isUpdate && (!Array.isArray(body?.components) || body.components.length === 0)) {
      return jsonResponse({ error: 'Tidak ada komponen yang dipilih untuk diperbarui.' }, 400);
    }

    const systemInstruction = isUpdate ? COMPONENT_UPDATE_SYSTEM_INSTRUCTION : COMPONENT_SYSTEM_INSTRUCTION;
    const includeTour = body?.includeTour !== false;
    const inputPrompt = isUpdate
      ? buildComponentUpdateUserPrompt({
          prompt,
          language,
          components: body.components,
          preserveStructure: body?.preserveStructure !== false,
        })
      : `Preferred language for names/descriptions: ${language === 'id' ? 'Indonesian' : 'English'}.${buildTourPromptAddendum(includeTour, language, 'component')}\nUser request: ${prompt}`;

    if (wantsStream) {
      return createSseResponse(async (emit) => {
        const result = await runGeminiJsonStreamInteraction(
          apiKey,
          {
            model,
            systemInstruction,
            input: inputPrompt,
            thinkingLevel: 'medium',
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
      systemInstruction,
      input: inputPrompt,
      thinkingLevel: 'medium',
    });
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[AI Component Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal menghasilkan komponen dengan AI.' },
      500
    );
  }
};
