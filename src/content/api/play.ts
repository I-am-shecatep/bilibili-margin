/** Cover hover preview: fetches a low-res MP4 direct link via wbi/playurl by BV+cid (validating https and deadline); when cid is missing on space/dynamic pages, pagelist backfills the first part (1P); in-memory cache with TTL and a size cap */
import { positiveId, type BiliId } from '../../shared/json';
import { getJSON, getWbi } from './http';

const capacity = 160;
const previewTtl = 5 * 60_000;
const cache = new Map<string, { promise: Promise<string | null>; until: number }>();
const cids = new Map<string, Promise<BiliId>>();

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  if (!map.has(key) && map.size >= capacity) map.delete(map.keys().next().value!);
  map.set(key, value);
}

/** 低清 MP4 直链，用于封面悬停预览 */
export function previewUrl(bvid: string, cid: BiliId): Promise<string | null> {
  if (!positiveId(cid)) return Promise.resolve(null);
  const key = `${bvid}:${cid}`;
  const cached = cache.get(key);
  if (cached && cached.until > Date.now()) return cached.promise;
  const promise = getWbi<{ durl?: { url: string }[] }>('/x/player/wbi/playurl', {
    bvid, cid, qn: 16, fnval: 1, fnver: 0, fourk: 0, platform: 'html5', high_quality: 1,
  }).then(d => {
    const url = new URL(d.durl?.[0]?.url ?? '');
    if (url.protocol === 'http:') url.protocol = 'https:';
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const deadline = Number(url.searchParams.get('deadline'));
    const hit = cache.get(key);
    if (deadline > 0 && hit?.promise === promise) hit.until = Math.min(hit.until, deadline * 1000);
    return deadline > 0 && deadline * 1000 <= Date.now() ? null : url.href;
  }).catch(() => null).then(url => {
    if (!url && cache.get(key)?.promise === promise) cache.delete(key);
    return url;
  });
  remember(cache, key, { promise, until: Date.now() + previewTtl });
  return promise;
}

/** 空间页、动态页的视频没有 cid（#2），悬停预览前按 BV 号补一个（取第 1P） */
export function cidOf(bvid: string): Promise<BiliId> {
  const hit = cids.get(bvid);
  if (hit) return hit;
  const promise = getJSON<{ cid: BiliId }[]>('/x/player/pagelist', { bvid })
    .then(parts => positiveId(parts?.[0]?.cid) ?? 0).catch(() => 0).then(cid => {
      if (!cid && cids.get(bvid) === promise) cids.delete(bvid);
      return cid;
    });
  remember(cids, bvid, promise);
  return promise;
}

export function invalidatePreview(bvid: string, cid: BiliId): void { cache.delete(`${bvid}:${cid}`); }
