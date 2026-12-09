/**
 * Video-position model (BV id + part + timestamp): parsing, validation, and constructing player-page URLs (margin_modal=1 marks modal mode),
 * plus the modal iframe's postMessage handshake validation (nonce must be a v4 UUID; origin restricted to trusted Bilibili origins).
 * Shared by the content script's modal playback, listen-later queue, and history page.
 */
import { trustedBiliOrigin } from './url';

export const VIDEO_ORIGIN = 'https://www.bilibili.com';
export const VIDEO_PATH = /^\/video\/(BV[0-9A-Za-z]{10})\/?$/i;
const noncePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface VideoPosition {
  bvid: string;
  p: number;
  t: number;
  title: string;
}

export function readVideoPosition(value: unknown): VideoPosition | null {
  if (!value || typeof value !== 'object') return null;
  const { bvid, p = 1, t = 0, title = '' } = value as Partial<VideoPosition>;
  if (typeof bvid !== 'string' || !/^BV[0-9A-Za-z]{10}$/i.test(bvid)
    || !Number.isSafeInteger(p) || p < 1 || !Number.isSafeInteger(t) || t < 0 || typeof title !== 'string') return null;
  return { bvid: 'BV' + bvid.slice(2), p, t, title: title.trim().slice(0, 200) };
}

export function parseVideoUrl(href: string): VideoPosition | null {
  try {
    const url = new URL(href, VIDEO_ORIGIN);
    if (url.protocol !== 'https:' || url.origin !== VIDEO_ORIGIN || url.username || url.password) return null;
    const bvid = VIDEO_PATH.exec(url.pathname)?.[1];
    const param = (name: 'p' | 't', fallback: number) => {
      const values = url.searchParams.getAll(name);
      const pattern = name === 'p' ? /^\d+$/ : /^\d+(?:\.\d+)?$/;
      if (values.length !== 1 || !pattern.test(values[0])) return fallback;
      const n = Math.floor(Number(values[0]));
      return Number.isSafeInteger(n) && n >= fallback ? n : fallback;
    };
    return readVideoPosition({ bvid, p: param('p', 1), t: param('t', 0) });
  } catch { return null; }
}

export function videoUrl(position: VideoPosition, modal = false): string {
  const target = readVideoPosition(position);
  if (!target) throw new TypeError('Invalid video position');
  const url = new URL('/video/' + target.bvid + '/', VIDEO_ORIGIN);
  if (modal) url.searchParams.set('margin_modal', '1');
  if (target.p > 1) url.searchParams.set('p', String(target.p));
  if (target.t > 0) url.searchParams.set('t', String(target.t));
  return url.href;
}

export function readModalMessage(event: MessageEvent, source: Window | null, origin: string,
  nonce?: string): Record<string, unknown> | null {
  if (!source || event.source !== source || !trustedBiliOrigin(origin) || event.origin !== origin) return null;
  const msg: unknown = event.data;
  if (!msg || typeof msg !== 'object') return null;
  const data = msg as Record<string, unknown>;
  if (typeof data.nonce !== 'string' || !noncePattern.test(data.nonce) || (nonce !== undefined && data.nonce !== nonce)) return null;
  if (nonce === undefined && data.type !== 'margin:modal-hello') return null;
  return data;
}
