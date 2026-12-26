import {
  createGeminiClients,
  jsonResponse,
  type PagesContext,
  readJsonBody,
  resolveTtsVoice,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const text = String(body?.text || '').trim();
    if (!text) {
      return jsonResponse({ error: 'Teks TTS tidak boleh kosong.' }, 400);
    }
    const apiKey = context.env.GEMINI_API_KEY;
    if (!apiKey) {
      return jsonResponse(
        { error: 'GEMINI_API_KEY belum dikonfigurasi di Cloudflare Pages Environment Variables.' },
        500
      );
    }

    const clippedText = text.slice(0, 1200);
    const voice = resolveTtsVoice(body?.voice);
    const rawLang = String(body?.language || 'id-ID').trim();
    const language = rawLang.startsWith('en') ? 'en-US' : 'id-ID';
    const style =
      String(body?.style || '').trim() ||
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
      return jsonResponse({ error: 'Respons audio Gemini kosong.' }, 502);
    }

    return jsonResponse({
      audio: audio.data,
      mimeType: audio.mime_type || 'audio/wav',
      voice,
      model: 'gemini-3.8-flash-lite-tts',
    });
  } catch (error: any) {
    console.error('[AI TTS Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal menghasilkan suara Gemini TTS.' },
      500
    );
  }
};
