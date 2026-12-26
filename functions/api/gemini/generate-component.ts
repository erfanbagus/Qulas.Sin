import {
  COMPONENT_SYSTEM_INSTRUCTION,
  createGeminiClients,
  extractJsonText,
  jsonResponse,
  type PagesContext,
  readJsonBody,
  resolveTextModel,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const prompt = String(body?.prompt || '').trim();
    const language = String(body?.language || 'id').trim();
    if (!prompt) {
      return jsonResponse({ error: 'Prompt tidak boleh kosong.' }, 400);
    }
    const apiKey = context.env.GEMINI_API_KEY;
    if (!apiKey) {
      return jsonResponse(
        { error: 'GEMINI_API_KEY belum dikonfigurasi di Cloudflare Pages Environment Variables.' },
        500
      );
    }

    const { ai } = createGeminiClients(apiKey);
    const model = resolveTextModel(body?.model);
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
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[AI Component Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal menghasilkan komponen dengan AI.' },
      500
    );
  }
};
