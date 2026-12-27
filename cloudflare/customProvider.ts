export const ENV_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,40}_(API_KEY|KEY|TOKEN)$/;

const BLOCKED_ENV_PREFIXES = [
  'FIREBASE_',
  'PRIVATE_',
  'AWS_',
  'JWT_',
  'SESSION_',
  'ADMIN_',
  'DB_',
  'DATABASE_',
  'CLOUDFLARE_',
  'OAUTH_',
  'SMTP_',
  'STRIPE_',
  'GOOGLE_APPLICATION_',
];

export function isValidSecretEnvName(raw: unknown): string {
  const name = String(raw || '').trim().toUpperCase();
  if (!ENV_KEY_PATTERN.test(name)) return '';
  if (BLOCKED_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) return '';
  return name;
}

export function isSafeProviderUrl(rawUrl: string, allowLocalhost = false): boolean {
  try {
    const parsed = new URL(rawUrl);
    const proto = parsed.protocol;
    const host = parsed.hostname.toLowerCase();

    if (host === 'metadata.google.internal' || host.endsWith('.internal')) return false;
    if (host.startsWith('169.254.')) return false;

    const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
    if (isLocal) return allowLocalhost && (proto === 'http:' || proto === 'https:');

    if (proto !== 'https:') return false;

    // Block RFC1918 private ranges on public cloud proxy calls
    if (
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs = 20000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error(`Timeout setelah ${Math.round(timeoutMs / 1000)} detik menunggu respons dari provider.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function buildProviderEndpoint(baseUrl: string, endpointPath: string): string {
  const cleanBase = String(baseUrl || '').trim().replace(/\/+$/, '');
  const cleanPath = String(endpointPath || '').trim();
  if (!cleanPath) return cleanBase;
  return `${cleanBase}${cleanPath.startsWith('/') ? '' : '/'}${cleanPath}`;
}

export function getSecretsStatus(env: Record<string, string | undefined>, extraNames: string[] = []): Record<string, boolean> {
  const names = new Set(['GEMINI_API_KEY', 'KENARI_API_KEY', 'OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'GROQ_API_KEY']);
  for (const n of extraNames) {
    const valid = isValidSecretEnvName(n);
    if (valid) names.add(valid);
  }
  const out: Record<string, boolean> = {};
  for (const name of names) {
    out[name] = Boolean(env[name] && String(env[name]).trim().length > 0);
  }
  return out;
}

function resolveProviderAuthToken(
  apiKey: string | undefined,
  secretEnvName: string | undefined,
  env: Record<string, string | undefined>
): { ok: true; token: string } | { ok: false; status: number; error: string } {
  const directKey = String(apiKey || '').trim();
  if (directKey) {
    return { ok: true, token: directKey };
  }

  if (secretEnvName) {
    const safeName = isValidSecretEnvName(secretEnvName);
    if (!safeName) {
      return {
        ok: false,
        status: 400,
        error: 'API Key belum diisi di Pengaturan AI Provider.',
      };
    }
    const envToken = env[safeName];
    if (!envToken || !String(envToken).trim()) {
      return {
        ok: false,
        status: 400,
        error: `API Key belum diisi di Pengaturan AI Provider (dan secret server ${safeName} belum dikonfigurasi).`,
      };
    }
    return { ok: true, token: String(envToken).trim() };
  }

  return { ok: true, token: '' };
}

export async function proxyCustomTextCompletion(
  params: {
    baseUrl: string;
    endpointPath?: string;
    model: string;
    apiKey?: string;
    secretEnvName?: string;
    systemInstruction: string;
    userPrompt: string;
    temperature?: number;
    extraBody?: Record<string, any>;
    authHeader?: string;
    authPrefix?: string;
  },
  env: Record<string, string | undefined>,
  allowLocalhost = false
): Promise<{ status: number; body: any }> {
  const fullUrl = buildProviderEndpoint(params.baseUrl, params.endpointPath || '/chat/completions');
  if (!isSafeProviderUrl(fullUrl, allowLocalhost)) {
    return {
      status: 400,
      body: { error: 'URL provider tidak valid. Gunakan HTTPS publik (atau localhost hanya di mode lokal).' },
    };
  }

  const model = String(params.model || '').trim();
  if (!model) {
    return { status: 400, body: { error: 'Nama model provider wajib diisi.' } };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const authResolved = resolveProviderAuthToken(params.apiKey, params.secretEnvName, env);
  if (!authResolved.ok) {
    return { status: authResolved.status, body: { error: authResolved.error } };
  }
  if (authResolved.token) {
    const headerKey = String(params.authHeader || 'Authorization').trim() || 'Authorization';
    const prefix = params.authPrefix === undefined ? 'Bearer ' : String(params.authPrefix);
    headers[headerKey] = `${prefix}${authResolved.token}`;
  }

  const payload: Record<string, any> = {
    model,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: params.userPrompt },
    ],
    temperature: typeof params.temperature === 'number' ? params.temperature : 0.6,
    ...(params.extraBody && typeof params.extraBody === 'object' ? params.extraBody : {}),
  };

  let upstream: Response;
  try {
    upstream = await fetchWithTimeout(fullUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    }, 30000);
  } catch (err: any) {
    return {
      status: /Timeout/i.test(err?.message || '') ? 504 : 502,
      body: { error: `Gagal menghubungi provider (${fullUrl}): ${err?.message || 'Network/DNS error'}` },
    };
  }

  const rawText = await upstream.text();
  if (!upstream.ok) {
    const outStatus = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
    const isCfDns = upstream.status === 530 || /error code:\s*(1016|1033)/i.test(rawText);
    const errMsg = isCfDns
      ? `Provider upstream tidak dapat dijangkau (530 / Origin DNS Error) di ${fullUrl}. Periksa kembali Base URL provider Anda.`
      : `Provider error (${upstream.status}): ${rawText.slice(0, 320)}`;
    return {
      status: outStatus,
      body: { error: errMsg },
    };
  }

  let data: any;
  try {
    data = JSON.parse(rawText);
  } catch {
    return { status: 502, body: { error: 'Respons provider bukan JSON valid.' } };
  }

  const content =
    data?.choices?.[0]?.message?.content ??
    data?.output_text ??
    data?.candidates?.[0]?.content?.parts?.[0]?.text ??
    data?.content ??
    '';

  return { status: 200, body: { text: typeof content === 'string' ? content : JSON.stringify(content), rawModel: model } };
}

export async function proxyCustomTextStream(
  params: {
    baseUrl: string;
    endpointPath?: string;
    model: string;
    apiKey?: string;
    secretEnvName?: string;
    systemInstruction: string;
    userPrompt: string;
    temperature?: number;
    extraBody?: Record<string, any>;
    authHeader?: string;
    authPrefix?: string;
  },
  env: Record<string, string | undefined>,
  allowLocalhost: boolean,
  emit: (event: 'status' | 'delta', data: Record<string, any>) => void
): Promise<{ rawText: string; chunks: number; elapsedMs: number; streamed: boolean }> {
  const startedAt = Date.now();
  const fullUrl = buildProviderEndpoint(params.baseUrl, params.endpointPath || '/chat/completions');
  if (!isSafeProviderUrl(fullUrl, allowLocalhost)) {
    throw new Error('URL provider tidak valid. Gunakan HTTPS publik (atau localhost hanya di mode lokal).');
  }

  const model = String(params.model || '').trim();
  if (!model) {
    throw new Error('Nama model provider wajib diisi.');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
  };

  const authResolved = resolveProviderAuthToken(params.apiKey, params.secretEnvName, env);
  if (!authResolved.ok) {
    throw new Error(authResolved.error);
  }
  if (authResolved.token) {
    const headerKey = String(params.authHeader || 'Authorization').trim() || 'Authorization';
    const prefix = params.authPrefix === undefined ? 'Bearer ' : String(params.authPrefix);
    headers[headerKey] = `${prefix}${authResolved.token}`;
  }

  const payload: Record<string, any> = {
    model,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: params.userPrompt },
    ],
    temperature: typeof params.temperature === 'number' ? params.temperature : 0.6,
    ...(params.extraBody && typeof params.extraBody === 'object' ? params.extraBody : {}),
    stream: true,
  };

  emit('status', {
    stage: 'connect',
    message: `Menghubungi ${model} (${fullUrl})...`,
    elapsedMs: Date.now() - startedAt,
  });

  let upstream: Response;
  try {
    upstream = await fetchWithTimeout(
      fullUrl,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      },
      60000
    );
  } catch (err: any) {
    throw new Error(`Gagal menghubungi provider (${fullUrl}): ${err?.message || 'Network/DNS error'}`);
  }

  if (!upstream.ok) {
    const rawText = await upstream.text().catch(() => '');
    const isCfDns = upstream.status === 530 || /error code:\s*(1016|1033)/i.test(rawText);
    const errMsg = isCfDns
      ? `Provider upstream tidak dapat dijangkau (530 / Origin DNS Error) di ${fullUrl}. Periksa kembali Base URL provider Anda.`
      : `Provider error (${upstream.status}): ${rawText.slice(0, 320)}`;
    throw new Error(errMsg);
  }

  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('text/event-stream') || !upstream.body) {
    const rawText = await upstream.text();
    let content = '';
    try {
      const data = JSON.parse(rawText);
      const extracted =
        data?.choices?.[0]?.message?.content ??
        data?.output_text ??
        data?.candidates?.[0]?.content?.parts?.[0]?.text ??
        data?.content ??
        '';
      content = typeof extracted === 'string' ? extracted : JSON.stringify(extracted);
    } catch {
      throw new Error('Respons provider bukan JSON/SSE valid.');
    }
    emit('status', {
      stage: 'fallback',
      message: 'Provider mengembalikan respons JSON penuh (non-stream).',
      elapsedMs: Date.now() - startedAt,
    });
    if (content) {
      emit('delta', {
        text: content,
        chars: content.length,
        chunks: 1,
        elapsedMs: Date.now() - startedAt,
      });
    }
    return { rawText: content, chunks: content ? 1 : 0, elapsedMs: Date.now() - startedAt, streamed: false };
  }

  const reader = upstream.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let fullText = '';
  let chunks = 0;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) continue;
      const payloadStr = trimmed.slice(5).trim();
      if (!payloadStr || payloadStr === '[DONE]') continue;
      try {
        const evt = JSON.parse(payloadStr);
        const piece =
          evt?.choices?.[0]?.delta?.content ??
          evt?.choices?.[0]?.message?.content ??
          evt?.delta?.text ??
          evt?.candidates?.[0]?.content?.parts?.[0]?.text ??
          evt?.output_text ??
          '';
        if (piece && typeof piece === 'string') {
          if (chunks === 0) {
            emit('status', {
              stage: 'streaming',
              message: `Menerima stream token pertama dari ${model}...`,
              elapsedMs: Date.now() - startedAt,
            });
          }
          fullText += piece;
          chunks += 1;
          emit('delta', {
            text: piece,
            chars: fullText.length,
            chunks,
            elapsedMs: Date.now() - startedAt,
          });
        }
      } catch {
        // Ignore partial or non-JSON keepalive comments
      }
    }
  }

  return { rawText: fullText, chunks, elapsedMs: Date.now() - startedAt, streamed: true };
}

export async function proxyCustomTts(
  params: {
    baseUrl: string;
    endpointPath?: string;
    model?: string;
    voice?: string;
    text: string;
    language?: string;
    speed?: number;
    responseFormat?: string;
    apiKey?: string;
    secretEnvName?: string;
    extraBody?: Record<string, any>;
    authHeader?: string;
    authPrefix?: string;
  },
  env: Record<string, string | undefined>,
  allowLocalhost = false
): Promise<{ status: number; body: any }> {
  const fullUrl = buildProviderEndpoint(params.baseUrl, params.endpointPath || '/audio/speech');
  if (!isSafeProviderUrl(fullUrl, allowLocalhost)) {
    return {
      status: 400,
      body: { error: 'URL provider TTS tidak valid. Gunakan HTTPS publik (atau localhost hanya di mode lokal).' },
    };
  }

  const text = String(params.text || '').trim().slice(0, 1200);
  if (!text) {
    return { status: 400, body: { error: 'Teks TTS tidak boleh kosong.' } };
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  const authResolved = resolveProviderAuthToken(params.apiKey, params.secretEnvName, env);
  if (!authResolved.ok) {
    return { status: authResolved.status, body: { error: authResolved.error } };
  }
  if (authResolved.token) {
    const headerKey = String(params.authHeader || 'Authorization').trim() || 'Authorization';
    const prefix = params.authPrefix === undefined ? 'Bearer ' : String(params.authPrefix);
    headers[headerKey] = `${prefix}${authResolved.token}`;
  }

  const modelStr = String(params.model || '').trim();
  const inferredDefaultFormat = /gemini.*tts/i.test(modelStr) ? 'wav' : 'mp3';
  let chosenFormat = String(params.responseFormat || inferredDefaultFormat).trim().toLowerCase() || inferredDefaultFormat;

  const formatMimeMap: Record<string, string> = {
    wav: 'audio/wav',
    mp3: 'audio/mpeg',
    mpeg: 'audio/mpeg',
    opus: 'audio/opus',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    aac: 'audio/aac',
    pcm: 'audio/L16;rate=24000;channels=1',
  };

  const sendTtsRequest = async (fmt: string): Promise<Response> => {
    const payload: Record<string, any> = {
      input: text,
      ...(modelStr ? { model: modelStr } : {}),
      ...(params.voice ? { voice: String(params.voice).trim() } : {}),
      response_format: fmt,
      ...(typeof params.speed === 'number' ? { speed: Math.max(0.5, Math.min(2, params.speed)) } : {}),
      ...(params.extraBody && typeof params.extraBody === 'object' ? params.extraBody : {}),
    };
    return fetchWithTimeout(fullUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    }, 20000);
  };

  let upstream: Response;
  try {
    upstream = await sendTtsRequest(chosenFormat);
  } catch (err: any) {
    return {
      status: 502,
      body: { error: `Gagal menghubungi provider TTS (${fullUrl}): ${err?.message || 'Network/DNS error'}` },
    };
  }

  if (!upstream.ok) {
    const errText = await upstream.text();
    if (upstream.status === 400 && /response_format/i.test(errText)) {
      const match = errText.match(/choose one of:\s*([a-z0-9,\s]+)/i);
      const allowed = match
        ? match[1].split(',').map((s) => s.trim().toLowerCase()).filter((s) => Boolean(formatMimeMap[s]))
        : [];
      const fallbackFmt = allowed[0] || (chosenFormat !== 'wav' ? 'wav' : '');
      if (fallbackFmt && fallbackFmt !== chosenFormat) {
        chosenFormat = fallbackFmt;
        try {
          upstream = await sendTtsRequest(chosenFormat);
        } catch (err: any) {
          return {
            status: 502,
            body: { error: `Gagal menghubungi provider TTS (${fullUrl}): ${err?.message || 'Network/DNS error'}` },
          };
        }
      } else {
        return {
          status: 400,
          body: { error: `Provider TTS error (400): ${errText.slice(0, 320)}` },
        };
      }
    } else {
      const outStatus = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
      const isCfDns = upstream.status === 530 || /error code:\s*(1016|1033)/i.test(errText);
      const errMsg = isCfDns
        ? `Provider TTS tidak dapat dijangkau (530 / Origin DNS Error) di ${fullUrl}. Periksa kembali Base URL provider Anda.`
        : `Provider TTS error (${upstream.status}): ${errText.slice(0, 320)}`;
      return {
        status: outStatus,
        body: { error: errMsg },
      };
    }
  }

  if (!upstream.ok) {
    const retryErrText = await upstream.text();
    const outStatus = upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502;
    return {
      status: outStatus,
      body: { error: `Provider TTS error (${upstream.status}): ${retryErrText.slice(0, 320)}` },
    };
  }

  const fallbackMime = formatMimeMap[chosenFormat] || 'audio/wav';
  const rawCt = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const contentType = rawCt && rawCt !== 'application/octet-stream' ? rawCt : fallbackMime;
  if (contentType.includes('application/json')) {
    const json: any = await upstream.json();
    let audioBase64 = String(json?.audio || json?.data || json?.audio_base64 || '').trim();
    if (!audioBase64) {
      return { status: 502, body: { error: 'Respons JSON provider TTS tidak berisi data audio base64.' } };
    }
    let resolvedMime = String(json?.mimeType || json?.mime_type || fallbackMime).trim();
    const dataUriMatch = audioBase64.match(/^data:([^;]+);base64,(.+)$/s);
    if (dataUriMatch) {
      resolvedMime = dataUriMatch[1].trim() || resolvedMime;
      audioBase64 = dataUriMatch[2].trim();
    }
    return {
      status: 200,
      body: {
        audio: audioBase64,
        mimeType: resolvedMime || fallbackMime,
        voice: params.voice || '',
        model: modelStr || 'custom-tts',
        responseFormat: chosenFormat,
      },
    };
  }

  const buffer = await upstream.arrayBuffer();
  if (!buffer || buffer.byteLength === 0) {
    return { status: 502, body: { error: `Provider TTS mengembalikan audio kosong (${chosenFormat}).` } };
  }
  return {
    status: 200,
    body: {
      audio: arrayBufferToBase64(buffer),
      mimeType: contentType,
      voice: params.voice || '',
      model: modelStr || 'custom-tts',
      responseFormat: chosenFormat,
    },
  };
}
