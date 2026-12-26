import {
  jsonResponse,
  type PagesContext,
  readJsonBody,
  resolveGeminiApiKey,
  resolveTextModel,
  runGeminiJsonInteraction,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const componentName = String(body?.componentName || '').trim();
    const description = String(body?.description || '').trim();
    const steps = Array.isArray(body?.steps) ? body.steps.slice(0, 30) : [];
    const language = String(body?.language || 'id').trim();
    const apiKey = resolveGeminiApiKey(body?.apiKey, context.env.GEMINI_API_KEY);
    if (!apiKey) {
      return jsonResponse(
        { error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.' },
        401
      );
    }

    const parsed = await runGeminiJsonInteraction(apiKey, {
      model: resolveTextModel(body?.model || 'gemini-helium'),
      systemInstruction: `Write natural, friendly, concise spoken tour narration scripts (1-2 short sentences per step) for a visual flow editor guide. Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] } with the exact same number of steps as provided.`,
      input: `Language: ${language === 'id' ? 'Indonesian' : 'English'}\nComponent: ${componentName}\nDescription: ${description}\nRecorded actions:\n${JSON.stringify(steps, null, 2)}`,
      thinkingLevel: 'minimal',
    });
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[AI Tour Script Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal membuat naskah tour.' },
      500
    );
  }
};
