import { jsonResponse } from '../../cloudflare/geminiShared';

export const onRequestGet = () => {
  return jsonResponse({ ok: true });
};
