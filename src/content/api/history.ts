/* eslint-disable @typescript-eslint/no-explicit-any */
/** Watch history: cursor-paginated list and search on /x/web-interface/history, plus deleting single entries, clearing all, and the pause-recording toggle; archive/live/article/PGC and other businesses are normalized into HistItem with a working jump link restored */
import { positiveId, decimalId, type BiliId } from '../../shared/json';
import { httpUrl } from '../../shared/url';
import { getJSON, postForm, https } from './http';

export type HistKind = 'all' | 'archive' | 'live' | 'article';
export interface HistItem {
  kid: string; kind: string; title: string; cover: string; author: string; mid: BiliId; face: string;
  url: string; viewAt: number; progress: number; duration: number; badge: string; device: string; live: boolean;
}
export interface Cursor { max: BiliId; view_at: number; business: string }


function toItem(x: any): HistItem {
  const h = x.history ?? {};
  const biz: string = h.business ?? '';
  const id = positiveId(biz === 'pgc' ? h.epid || h.oid : h.oid);
  let url = httpUrl(x.uri) ?? '';
  if (!url && biz === 'archive' && h.bvid) url = `https://www.bilibili.com/video/${h.bvid}`;
  if (biz === 'archive' && h.bvid) {
    let target = new URL(`https://www.bilibili.com/video/${h.bvid}`);
    try {
      const supplied = new URL(https(url));
      if (supplied.hostname === 'www.bilibili.com' &&
          [ `/video/${h.bvid}`, `/video/av${h.oid}` ].includes(supplied.pathname.replace(/\/$/, ''))) target = supplied;
    } catch { /* 缺少有效 uri 时使用历史记录中的视频 ID。 */ }
    const page = Number(h.page);
    if (Number.isInteger(page) && page > 0) target.searchParams.set('p', String(page));
    url = target.href;
  }
  if (!url && id && biz === 'live') url = `https://live.bilibili.com/${id}`;
  if (!url && id && biz === 'article') url = `https://www.bilibili.com/read/cv${id}`;
  if (!url && id && biz === 'pgc') url = `https://www.bilibili.com/bangumi/play/ep${id}`;
  const dev = h.dt === 1 || h.dt === 3 || h.dt === 5 || h.dt === 7 ? '手机' : h.dt === 4 || h.dt === 6 ? '平板' : h.dt === 33 ? '电视' : '电脑';
  return {
    kid: id && /^[a-z][a-z0-9_]*$/.test(biz) ? `${biz}_${id}` : '', kind: biz, title: x.title || x.show_title || '', cover: https(x.cover || x.covers?.[0]),
    author: x.author_name ?? '', mid: positiveId(x.author_mid) ?? 0, face: https(x.author_face),
    url: https(url), viewAt: x.view_at ?? 0, progress: x.progress ?? 0, duration: x.duration ?? 0,
    badge: x.badge ?? '', device: dev, live: biz === 'live' && x.live_status === 1,
  };
}

export async function historyList(kind: HistKind, c: Cursor | null): Promise<{ list: HistItem[]; cursor: Cursor | null }> {
  if (c && decimalId(c.max) === undefined) throw new Error('历史记录游标无效');
  const d = await getJSON<any>('/x/web-interface/history/cursor', { type: kind, ps: 30, max: c?.max ?? 0, view_at: c?.view_at ?? 0, business: c?.business ?? '' }, undefined, ['max']);
  const list = (d.list ?? []).map(toItem);
  const cur = d.cursor;
  return { list, cursor: list.length && cur && decimalId(cur.max) !== undefined && (positiveId(cur.max) || cur.view_at) ? { max: cur.max, view_at: cur.view_at, business: cur.business ?? '' } : null };
}

export async function historySearch(keyword: string, page: number): Promise<{ list: HistItem[]; more: boolean }> {
  const d = await getJSON<any>('/x/web-interface/history/search', { pn: page, keyword, business: 'all' });
  const list = (d.list ?? []).map(toItem);
  return { list, more: !!d.has_more };
}

export async function deleteHistory(kid: string) {
  const match = typeof kid === 'string' && /^[a-z][a-z0-9_]*_([0-9]+)$/.exec(kid);
  if (!match || !positiveId(match[1])) throw new Error('历史记录标识无效');
  return postForm<unknown>('/x/v2/history/delete', { kid });
}
export const clearHistory = () => postForm<unknown>('/x/v2/history/clear', {});
/** 是否在记录历史：shadow=true 表示「暂停记录」 */
export const historyPaused = () => getJSON<boolean>('/x/v2/history/shadow');
export const setHistoryPaused = (paused: boolean) => postForm<unknown>('/x/v2/history/shadow/set', { switch: String(paused) });
