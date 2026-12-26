import {
  createGeminiClients,
  extractJsonText,
  FLOW_SYSTEM_INSTRUCTION,
  jsonResponse,
  type PagesContext,
  readJsonBody,
  resolveTextModel,
} from '../../../cloudflare/geminiShared';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const prompt = String(body?.prompt || '').trim();
    const palette = Array.isArray(body?.palette) ? body.palette.slice(0, 80) : [];
    const language = String(body?.language || 'id').trim();
    if (!prompt) {
      return jsonResponse({ error: 'Deskripsi flow tidak boleh kosong.' }, 400);
    }
    const apiKey = context.env.GEMINI_API_KEY;
    if (!apiKey) {
      return jsonResponse(
        { error: 'GEMINI_API_KEY belum dikonfigurasi di Cloudflare Pages Environment Variables.' },
        500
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

    const { ai } = createGeminiClients(apiKey);
    const model = resolveTextModel(body?.model);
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
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[AI Flow Error]', error);
    return jsonResponse(
      { error: error?.message || 'Gagal menghasilkan flow dengan AI.' },
      500
    );
  }
};
