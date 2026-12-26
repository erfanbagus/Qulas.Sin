import {
  jsonResponse,
  type PagesContext,
  readJsonBody,
  resolveGeminiApiKey,
  runGeminiTtsInteraction,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const text = String(body?.text || '').trim();
    if (!text) {
      return jsonResponse({ error: 'Teks TTS tidak boleh kosong.' }, 400);
    }
    const apiKey = resolveGeminiApiKey(body?.apiKey, context.env.GEMINI_API_KEY);
    if (!apiKey) {
      return jsonResponse(
        { error: 'API Key Gemini belum diisi. Masukkan API Key Anda di Pengaturan AI Provider.' },
        401
      );
    }

    const result = await runGeminiTtsInteraction(apiKey, {
      text,
      voice: body?.voice,
      language: body?.language,
      style: body?.style,
    });
    return jsonResponse(result);
  } catch (error: any) {
    console.error('[AI TTS Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal menghasilkan suara Gemini TTS.' },
      500
    );
  }
};
