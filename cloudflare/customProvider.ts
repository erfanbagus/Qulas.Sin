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
    upstream = await fetch(fullUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  } catch (err: any) {
    return {
      status: 502,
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

  const payload: Record<string, any> = {
    input: text,
    ...(params.model ? { model: String(params.model).trim() } : {}),
    ...(params.voice ? { voice: String(params.voice).trim() } : {}),
    ...(params.responseFormat ? { response_format: String(params.responseFormat).trim() } : { response_format: 'mp3' }),
    ...(typeof params.speed === 'number' ? { speed: Math.max(0.5, Math.min(2, params.speed)) } : {}),
    ...(params.extraBody && typeof params.extraBody === 'object' ? params.extraBody : {}),
  };

  let upstream: Response;
  try {
    upstream = await fetch(fullUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  } catch (err: any) {
    return {
      status: 502,
      body: { error: `Gagal menghubungi provider TTS (${fullUrl}): ${err?.message || 'Network/DNS error'}` },
    };
  }

  if (!upstream.ok) {
    const errText = await upstream.text();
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

  const contentType = upstream.headers.get('content-type') || 'audio/mpeg';
  if (contentType.includes('application/json')) {
    const json: any = await upstream.json();
    const audioBase64 = json?.audio || json?.data || json?.audio_base64 || '';
    if (!audioBase64) {
      return { status: 502, body: { error: 'Respons JSON provider TTS tidak berisi data audio base64.' } };
    }
    return {
      status: 200,
      body: {
        audio: audioBase64,
        mimeType: json?.mimeType || json?.mime_type || 'audio/mpeg',
        voice: params.voice || '',
        model: params.model || 'custom-tts',
      },
    };
  }

  const buffer = await upstream.arrayBuffer();
  return {
    status: 200,
    body: {
      audio: arrayBufferToBase64(buffer),
      mimeType: contentType.split(';')[0].trim() || 'audio/mpeg',
      voice: params.voice || '',
      model: params.model || 'custom-tts',
    },
  };
}
