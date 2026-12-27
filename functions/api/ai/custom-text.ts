import {
  buildComponentUpdateUserPrompt,
  buildTourChoreographyUserPrompt,
  buildTourPromptAddendum,
  COMPONENT_SYSTEM_INSTRUCTION,
  COMPONENT_UPDATE_SYSTEM_INSTRUCTION,
  createSseResponse,
  extractJsonText,
  FLOW_SYSTEM_INSTRUCTION,
  jsonResponse,
  type PagesContext,
  readJsonBody,
  TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION,
} from '../../../cloudflare/geminiShared';
import { proxyCustomTextCompletion, proxyCustomTextStream } from '../../../cloudflare/customProvider';

export const onRequestPost = async (context: PagesContext) => {
  try {
    const body = await readJsonBody(context.request);
    const mode = String(body?.mode || 'component');
    const prompt = String(body?.prompt || '').trim();
    const language = String(body?.language || 'id').trim();
    const provider = body?.provider || {};
    const wantsStream = Boolean(body?.stream) && mode !== 'test';

    if (!prompt && mode !== 'test' && mode !== 'tour_choreography') {
      return jsonResponse({ error: 'Prompt tidak boleh kosong.' }, 400);
    }

    const includeTour = body?.includeTour !== false;
    let systemInstruction = COMPONENT_SYSTEM_INSTRUCTION;
    let userPrompt = `Preferred language: ${language === 'id' ? 'Indonesian' : 'English'}.${buildTourPromptAddendum(includeTour, language, 'component')}\nUser request: ${prompt}`;

    if (mode === 'test') {
      systemInstruction = 'Reply strictly with JSON: {"ok":true,"message":"connected"}';
      userPrompt = 'Ping';
    } else if (mode === 'update_component') {
      if (!Array.isArray(body?.components) || body.components.length === 0) {
        return jsonResponse({ error: 'Tidak ada komponen yang dipilih untuk diperbarui.' }, 400);
      }
      systemInstruction = COMPONENT_UPDATE_SYSTEM_INSTRUCTION;
      userPrompt = buildComponentUpdateUserPrompt({
        prompt,
        language,
        components: body.components,
        preserveStructure: body?.preserveStructure !== false,
      });
    } else if (mode === 'flow') {
      const palette = Array.isArray(body?.palette) ? body.palette.slice(0, 80) : [];
      const paletteSummary = palette.map((c: any) => ({
        id: c.id,
        name: c.name,
        ports: Array.isArray(c.ports)
          ? c.ports.map((p: any, idx: number) => ({ portId: p.portId || `port-${idx}`, type: p.type }))
          : [],
        stateKeys: c.state && typeof c.state === 'object' ? Object.keys(c.state) : [],
      }));
      systemInstruction = FLOW_SYSTEM_INSTRUCTION;
      userPrompt = `Preferred language for title, description, and tourSteps: ${language === 'id' ? 'Indonesian' : 'English'}.${buildTourPromptAddendum(includeTour, language, 'flow')}\n\nAvailable palette components:\n${JSON.stringify(paletteSummary, null, 2)}\n\nUser request: ${prompt}`;
    } else if (mode === 'tour_script') {
      systemInstruction = 'Write natural, friendly, concise spoken tour narration scripts (1-2 short sentences per step). Return STRICT JSON: { "title": "...", "steps": [ { "narration": "..." } ] }.';
      userPrompt = `Language: ${language === 'id' ? 'Indonesian' : 'English'}\nComponent: ${body?.componentName || ''}\nDescription: ${body?.description || ''}\nRecorded actions:\n${JSON.stringify(body?.steps || [], null, 2)}`;
    } else if (mode === 'tour_choreography') {
      systemInstruction = TOUR_CHOREOGRAPHY_SYSTEM_INSTRUCTION;
      userPrompt = buildTourChoreographyUserPrompt({
        kind: body?.kind === 'flow' ? 'flow' : 'component',
        language,
        userRequest: prompt || String(body?.userRequest || ''),
        generatedSummary: body?.generatedSummary || {},
        palette: Array.isArray(body?.palette) ? body.palette.slice(0, 60) : [],
      });
    }

    if (wantsStream) {
      return createSseResponse(async (emit) => {
        const result = await proxyCustomTextStream(
          {
            baseUrl: provider.baseUrl,
            endpointPath: provider.endpointPath || '/chat/completions',
            model: provider.model,
            apiKey: provider.apiKey || body?.apiKey || '',
            secretEnvName: provider.secretEnvName || '',
            systemInstruction,
            userPrompt,
            temperature: typeof provider.temperature === 'number' ? provider.temperature : 0.6,
            extraBody: provider.extraBody,
            authHeader: provider.authHeader,
            authPrefix: provider.authPrefix,
          },
          context.env as Record<string, string | undefined>,
          false,
          emit
        );
        emit('status', {
          stage: 'parse',
          message: `Memvalidasi JSON (${result.rawText.length} karakter, ${result.chunks} chunk)...`,
          elapsedMs: result.elapsedMs,
        });
        const parsed = JSON.parse(extractJsonText(result.rawText));
        emit('done', {
          data: parsed,
          chars: result.rawText.length,
          chunks: result.chunks,
          elapsedMs: result.elapsedMs,
        });
      });
    }

    const result = await proxyCustomTextCompletion(
      {
        baseUrl: provider.baseUrl,
        endpointPath: provider.endpointPath || '/chat/completions',
        model: provider.model,
        apiKey: provider.apiKey || body?.apiKey || '',
        secretEnvName: provider.secretEnvName || '',
        systemInstruction,
        userPrompt,
        temperature: typeof provider.temperature === 'number' ? provider.temperature : 0.6,
        extraBody: provider.extraBody,
        authHeader: provider.authHeader,
        authPrefix: provider.authPrefix,
      },
      context.env as Record<string, string | undefined>,
      false
    );

    if (result.status !== 200) {
      return jsonResponse(result.body, result.status);
    }

    if (mode === 'test') {
      return jsonResponse({ ok: true, model: result.body.rawModel, sample: String(result.body.text || '').slice(0, 120) });
    }

    const parsed = JSON.parse(extractJsonText(result.body.text));
    return jsonResponse(parsed);
  } catch (error: any) {
    console.error('[Custom AI Text Error]', error);
    return jsonResponse({ error: error?.message || 'Gagal memproses respons JSON dari provider.' }, 500);
  }
};
