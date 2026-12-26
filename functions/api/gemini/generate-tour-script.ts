import {
  createGeminiClients,
  extractJsonText,
  jsonResponse,
  type PagesContext,
  readJsonBody,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const componentName = String(body?.componentName || '').trim();
    const description = String(body?.description || '').trim();
    const steps = Array.isArray(body?.steps) ? body.steps.slice(0, 30) : [];
    const language = String(body?.language || 'id').trim();
    const apiKey = context.env.GEMINI_API_KEY;
    if (!apiKey) {
      return jsonResponse(
        { error: 'GEMINI_API_KEY belum dikonfigurasi di Cloudflare Pages Environment Variables.' },
        500
      );
    }

    const { ai } = createGeminiClients(apiKey);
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
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[AI Tour Script Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal membuat naskah tour.' },
      500
    );
  }
};
