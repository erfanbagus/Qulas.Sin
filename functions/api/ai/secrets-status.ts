import { jsonResponse, type PagesContext } from '../../../cloudflare/geminiShared';
import { getSecretsStatus } from '../../../cloudflare/customProvider';

export const onRequestGet = async (context: PagesContext) => {
  const url = new URL(context.request.url);
  const extra = (url.searchParams.get('keys') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 12);
  return jsonResponse({ secrets: getSecretsStatus(context.env as Record<string, string | undefined>, extra) });
};
