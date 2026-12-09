/** Bilibili API request base: getJSON (deduplicates identical signal-less requests), getWbi (WBI signing, retrying once with a fresh mixin key on -403), nav login-info cache, postForm/postJSON with bili_jct, and https URL normalization; on HTTP 412 / code -352 (risk control), native-guard is disabled so a refresh returns to the stock page */
import { readJson, type BiliId } from '../../shared/json';
import { md5 } from '../../shared/md5';
import { setGuard } from '../native-guard';

const API = 'https://api.bilibili.com';

interface Resp<T> { code: number; message?: string; data: T }

async function readResponse<T>(response: Response, extraIdKeys?: readonly string[]): Promise<Resp<T>> {
  if (response.status === 412) setGuard(false);
  if (!response.ok) throw new Error(`B 站接口请求失败（HTTP ${response.status}），请稍后重试`);
  let body: Resp<T>;
  try { body = await readJson(response, extraIdKeys); }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('B 站接口返回了非 JSON 页面，请稍后重试');
    throw error;
  }
  if (!body || typeof body.code !== 'number') throw new Error('B 站接口返回的数据格式异常，请稍后重试');
  if (body.code === -352) setGuard(false);
  return body;
}

const inFlight = new Map<string, Promise<unknown>>();

export async function getJSON<T>(path: string, params: Record<string, string | number> = {}, signal?: AbortSignal, extraIdKeys?: readonly string[]): Promise<T> {
  const q = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const url = `${API}${path}${q.size ? `?${q}` : ''}`;
  const run = async (): Promise<T> => {
    const res = await fetch(url, { credentials: 'include', signal });
    const body = await readResponse<T>(res, extraIdKeys);
    if (body.code !== 0) throw new Error(body.message || `code ${body.code}`);
    return body.data;
  };
  if (signal) return run();
  const key = extraIdKeys?.length ? `${url}#${extraIdKeys.join(',')}` : url;
  const pending = inFlight.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const promise = run().finally(() => { inFlight.delete(key); });
  inFlight.set(key, promise);
  return promise;
}

// ---- WBI signing ----
const MIXIN = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];
const NAV_TTL = 60_000;
const MIXIN_TTL = 30 * 60_000;
let mixinKey: Promise<string> | null = null;
let mixinAt = 0;
let lastResolvedMixin = '';

export interface NavInfo {
  isLogin: boolean;
  uname?: string;
  face?: string;
  mid?: BiliId;
  money?: number;
  vipStatus?: number;
  level_info?: { current_level?: number; current_exp?: number; next_exp?: number | string };
  wallet?: { bcoin_balance?: number };
  vip_label?: { text?: string };
  vip?: { nickname_color?: string };
  wbi_img: { img_url: string; sub_url: string };
}

let navCache: Promise<NavInfo> | null = null;
let navAt = 0;
export function nav(refresh = false): Promise<NavInfo> {
  if (refresh || (navCache && Date.now() - navAt > NAV_TTL)) navCache = null;
  // /nav answers code -101 when logged out but still carries wbi_img, so read it raw.
  if (!navCache) {
    navAt = Date.now();
    const pending = fetch(`${API}/x/web-interface/nav`, { credentials: 'include' })
      .then((r) => readResponse<NavInfo>(r))
      .then((b) => {
        if (!b.data) throw new Error(b.message || 'B 站登录信息暂时不可用，请重试');
        return b.data;
      })
      .catch((error) => {
        if (navCache === pending) { navCache = null; navAt = 0; }
        throw error;
      });
    navCache = pending;
  }
  return navCache;
}

function resetWbiCache(): void {
  mixinKey = null;
  mixinAt = 0;
  lastResolvedMixin = '';
  navCache = null;
  navAt = 0;
}

function invalidateWbiKey(failedKey: string): void {
  if (!failedKey || lastResolvedMixin === failedKey) resetWbiCache();
}

function getMixinKey(): Promise<string> {
  if (mixinKey && Date.now() - mixinAt > MIXIN_TTL) resetWbiCache();
  if (!mixinKey) {
    mixinAt = Date.now();
    const pending = nav().then(({ wbi_img }) => {
      if (!wbi_img?.img_url || !wbi_img?.sub_url) throw new Error('B 站签名信息暂时不可用，请重试');
      const name = (u: string) => u.slice(u.lastIndexOf('/') + 1).split('.')[0];
      const raw = name(wbi_img.img_url) + name(wbi_img.sub_url);
      const resolved = MIXIN.map((i) => raw[i]).join('').slice(0, 32);
      lastResolvedMixin = resolved;
      return resolved;
    }).catch((error) => {
      if (mixinKey === pending) {
        mixinKey = null;
        mixinAt = 0;
        lastResolvedMixin = '';
        navCache = null;
        navAt = 0;
      }
      throw error;
    });
    mixinKey = pending;
  }
  return mixinKey;
}

export async function getWbi<T>(path: string, params: Record<string, string | number>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    signal?.throwIfAborted();
    const key = await getMixinKey();
    signal?.throwIfAborted();
    const all: Record<string, string> = { ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])), wts: String(Math.round(Date.now() / 1000)) };
    const query = Object.keys(all).sort()
      .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(all[k].replace(/[!'()*]/g, ''))}`)
      .join('&');
    const res = await fetch(`${API}${path}?${query}&w_rid=${md5(query + key)}`, { credentials: 'include', signal });
    const body = await readResponse<T>(res);
    if (body.code === -403 && attempt === 0) {
      invalidateWbiKey(key);
      continue;
    }
    if (body.code !== 0) throw new Error(body.message || `code ${body.code}`);
    return body.data;
  }
  throw new Error('WBI 签名校验失败，请重试');
}

/** B 站的 csrf：bili_jct cookie */
export const csrf = () => document.cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/)?.[1] ?? '';
/** 图片 / 链接地址补 https：协议相对 // 和 http: 都改掉，拒绝危险协议（如 javascript:/data:） */
export const https = (u: unknown): string => {
  const raw = String(u ?? '').trim();
  if (!raw) return '';
  if (raw.startsWith('//')) return `https:${raw}`;
  if (/^http:\/\//i.test(raw)) return `https://${raw.slice(7)}`;
  if (/^https:\/\//i.test(raw)) return raw;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return '';
  return raw;
};
/** 带 bili_jct CSRF 的表单 POST */
export async function postForm<T>(path: string, form: Record<string, string | number>): Promise<T> {
  const body = new URLSearchParams(Object.entries({ ...form, csrf: csrf() }).map(([k, v]) => [k, String(v)]));
  const r = await fetch(`${API}${path}`, { method: 'POST', credentials: 'include', body });
  const j = await readJson(r);
  if (j.code !== 0) throw new Error(j.message || `code ${j.code}`);
  return j.data as T;
}

/** JSON 体 POST，csrf 走查询串（动态点赞 / 转发这类新接口） */
export async function postJSON<T>(path: string, body: unknown, query: Record<string, string> = {}): Promise<T> {
  const q = new URLSearchParams({ ...query, csrf: csrf() });
  const r = await fetch(`${API}${path}?${q}`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await readJson(r);
  if (j.code !== 0) throw new Error(j.message || `code ${j.code}`);
  return j.data as T;
}
