/**
 * URL trust utilities: trustedBiliOrigin validates the Bilibili page-origin whitelist (for postMessage / MessageSender checks),
 * and httpUrl normalizes untrusted input into a credential-free http(s) URL. Shared by the content script and background; neither is ever relaxed to arbitrary domains.
 */
const PAGE_ORIGINS = new Set([
  'https://www.bilibili.com', 'https://search.bilibili.com', 'https://space.bilibili.com',
  'https://t.bilibili.com', 'https://message.bilibili.com', 'https://live.bilibili.com',
]);

export function trustedBiliOrigin(origin: string): boolean {
  return PAGE_ORIGINS.has(origin);
}

/** Untrusted media and navigation targets may only use ordinary HTTP(S) URLs without credentials. */
export function httpUrl(value: unknown, base?: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return;
  try {
    const url = new URL(value.startsWith('//') ? 'https:' + value : value, base);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href;
  } catch { /* Invalid URL. */ }
}
