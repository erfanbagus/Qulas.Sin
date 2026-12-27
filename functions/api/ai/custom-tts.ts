import { jsonResponse, type PagesContext, readJsonBody } from '../../../cloudflare/geminiShared';
import { proxyCustomTts } from '../../../cloudflare/customProvider';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const provider = body?.provider || {};
    const result = await proxyCustomTts(
      {
        baseUrl: provider.baseUrl,
        endpointPath: provider.endpointPath || '/audio/speech',
        model: provider.model,
        voice: body?.voice || provider.voice,
        text: body?.text,
        language: body?.language || provider.language,
        speed: typeof body?.speed === 'number' ? body.speed : provider.speed,
        responseFormat: provider.responseFormat || undefined,
        apiKey: provider.apiKey || body?.apiKey || '',
        secretEnvName: provider.secretEnvName || '',
        extraBody: provider.extraBody,
        authHeader: provider.authHeader,
        authPrefix: provider.authPrefix,
      },
      context.env as Record<string, string | undefined>,
      false
    );
    return jsonResponse(result.body, result.status);
  } catch (error: any) {
    console.error('[Custom AI TTS Error]', error);
    return jsonResponse({ error: error?.message || 'Gagal menghasilkan suara dari provider TTS.' }, 500);
  }
};
