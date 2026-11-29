import { positiveId, decimalId, readJson, type BiliId } from '../../shared/json';
import { getJSON, nav } from './http';
import type { Video } from './feed';

export interface Folder { id: BiliId; title: string; count: number; cover: string; mid: BiliId; kind?: 'collected' | 'season'; /** 默认收藏夹不能删除 */ isDefault: boolean; isPrivate: boolean }

/** 其他人的空间只列公开收藏夹；登录者自己的空间也保留私密夹。 */
export async function publicFolders(mid: BiliId, page: number): Promise<{ list: Folder[]; more: boolean }> {
  if (!positiveId(mid)) throw new Error('空间标识无效');
  type Entry = { id: BiliId; title: string; media_count: number; cover?: string; attr?: number };
  const own = await nav().then(n => n.isLogin && decimalId(n.mid) === decimalId(mid), () => false);
  const data = await getJSON<{ list?: Entry[]; count?: number; has_more?: boolean } | null>(
    '/x/v3/fav/folder/created/list', { up_mid: mid, pn: page, ps: 20 });
  let list = data?.list || [], more = data?.has_more ?? page * 20 < (data?.count || 0);
  // 空间公开列表受隐私开关影响；完整列表只用于已核对身份的本人。
  if (own && (!data?.list || (page === 1 && !list.length))) {
    const all = await getJSON<{ list?: Entry[] } | null>('/x/v3/fav/folder/created/list-all', { up_mid: mid });
    list = (all?.list || []).slice((page - 1) * 20, page * 20);
    more = page * 20 < (all?.list?.length || 0);
  }
  return {
    list: list.filter(f => positiveId(f.id) && (own || (Number.isInteger(f.attr) && ((f.attr! & 1) === 0)))).map(f => ({
      id: f.id, title: f.title, count: f.media_count, cover: https(f.cover), mid, isDefault: ((f.attr ?? 0) & 2) === 0, isPrivate: ((f.attr ?? 0) & 1) === 1,
    })),
    more,
  };
}

export async function publicFolder(mid: BiliId, id: BiliId): Promise<Folder> {
  if (!positiveId(mid) || !positiveId(id)) throw new Error('收藏夹标识无效');
  const data = await getJSON<{ id: BiliId; mid: BiliId; title: string; media_count: number; cover?: string; attr: number } | null>('/x/v3/fav/folder/info', { media_id: id });
  if (!data || decimalId(data.id) !== decimalId(id) || decimalId(data.mid) !== decimalId(mid) || !Number.isInteger(data.attr)) throw new Error('收藏夹不可用或不属于当前空间');
  if (data.attr & 1) {
    const own = await nav().then(n => n.isLogin && decimalId(n.mid) === decimalId(mid), () => false);
    if (!own) throw new Error('收藏夹未公开');
  }
  return { id: data.id, mid, title: data.title, count: data.media_count, cover: https(data.cover), isDefault: (data.attr & 2) === 0, isPrivate: (data.attr & 1) === 1 };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export async function folders(refreshLogin = false, page = 1): Promise<Folder[] | null> {
  const n = await nav(refreshLogin);
  if (!n?.isLogin || !n.mid || !positiveId(n.mid)) return null;
  const data = await getJSON<{ list: any[] | null }>('/x/v3/fav/folder/created/list', { up_mid: n.mid, pn: page, ps: 50 });
  return (data.list ?? []).filter(f => positiveId(f.id)).map((f) => ({ id: f.id, title: f.title, count: f.media_count, cover: String(f.cover || '').replace(/^http:/, 'https:'), mid: n.mid!, isDefault: (f.attr & 2) === 0, isPrivate: (f.attr & 1) === 1 }));
}

export async function collectedFolders(page = 1, refreshLogin = false): Promise<{ list: Folder[]; more: boolean } | null> {
  const n = await nav(refreshLogin);
  if (!n?.isLogin || !n.mid || !positiveId(n.mid)) return null;
  const data = await getJSON<{ list: any[] | null; has_more: boolean }>('/x/v3/fav/folder/collected/list', { up_mid: n.mid, pn: page, ps: 50, platform: 'web' });
  return { list: (data.list ?? []).filter((f) => positiveId(f.id) && (f.type === 11 || f.type === 21)).map((f) => ({
    id: f.id, title: f.title, count: f.media_count, cover: https(f.cover), mid: n.mid!,
    kind: f.type === 21 ? 'season' : 'collected', isDefault: false, isPrivate: false,
  })), more: !!data.has_more };
}

export const folderUrl = (f: Folder) => `https://space.bilibili.com/${f.mid}/favlist?fid=${f.id}${f.kind ? `&ftype=collect&ctype=${f.kind === 'season' ? 21 : 11}` : ''}`;
const https = (url: unknown) => String(url || '').replace(/^http:/, 'https:').replace(/^\/\//, 'https://');
export const mediaVideo = (m: any, upper = m.upper): Video => ({
  bvid: m.bvid, aid: positiveId(m.id), cid: positiveId(m.ugc?.first_cid) ?? 0, title: m.title,
  cover: https(m.cover), duration: m.duration ?? 0,
  author: upper?.name ?? '', mid: positiveId(upper?.mid) ?? 0, face: upper?.face ?? '',
  views: m.cnt_info?.play ?? 0, danmaku: m.cnt_info?.danmaku ?? 0, pubdate: m.fav_time ?? m.pubtime ?? 0,
});

/** 原站的订阅合集接口一次返回完整 medias，由收藏抽屉缓存并分批展示。 */
export async function seasonVideos(id: BiliId): Promise<Video[]> {
  if (!positiveId(id)) throw new Error('收藏夹标识无效');
  const data = await getJSON<{ medias: any[] | null; info?: { upper?: any } }>('/x/space/fav/season/list', { season_id: id }, AbortSignal.timeout(12_000));
  return (data.medias ?? []).filter((m) => m.bvid && (m.attr == null || m.attr === 0)).map((m) => mediaVideo(m, m.upper ?? data.info?.upper));
}

export async function folderVideos(
  id: BiliId,
  page: number,
  keyword?: string,
  scope: 'folder' | 'all' = 'folder',
): Promise<{ list: Video[]; more: boolean }> {
  if (!positiveId(id)) throw new Error('收藏夹标识无效');
  const q = keyword?.trim();
  const data = await getJSON<{ medias: any[] | null; has_more: boolean }>(
    '/x/v3/fav/resource/list',
    { media_id: id, pn: page, ps: 20, platform: 'web', ...(q ? { keyword: q, ...(scope === 'all' ? { type: 1 } : {}) } : {}) },
    AbortSignal.timeout(12_000),
  );
  const list = (data.medias ?? [])
    .filter((m) => m.type === 2 && m.bvid && m.attr === 0)
    .map((m) => mediaVideo(m));
  return { list, more: !!data.has_more };
}

const csrf = () => document.cookie.match(/(?:^|;\s*)bili_jct=([^;]+)/)?.[1] ?? '';
async function post<T>(path: string, form: Record<string, string | number>): Promise<T> {
  const body = new URLSearchParams(Object.entries({ ...form, csrf: csrf() }).map(([k, v]) => [k, String(v)]));
  const r = await fetch(`https://api.bilibili.com${path}`, { method: 'POST', credentials: 'include', body });
  const j = await readJson(r);
  if (j.code !== 0) throw new Error(j.message || `code ${j.code}`);
  return j.data as T;
}

/** 新建收藏夹（B 站限制标题 20 字、简介 200 字） */
export async function createFolder(title: string, isPrivate: boolean, intro = ''): Promise<Folder> {
  const n = await nav();
  const d = await post<any>('/x/v3/fav/folder/add', { title, intro, privacy: isPrivate ? 1 : 0, cover: '' });
  if (!positiveId(d.id)) throw new Error('创建收藏夹返回的编号无效');
  return { id: d.id, title: d.title ?? title, count: 0, cover: '', mid: n.mid ?? 0, isDefault: false, isPrivate };
}

/** 删除收藏夹（连同里面的收藏记录，B 站不可恢复） */
export async function deleteFolder(id: BiliId) {
  if (!positiveId(id)) throw new Error('收藏夹标识无效');
  return post<unknown>('/x/v3/fav/folder/del', { media_ids: id });
}

/** Remove one resource from this owned folder, without deleting the video or other favorites. */
export async function removeFolderVideo(folder: BiliId, aid: BiliId): Promise<void> {
  if (!positiveId(aid)) throw new Error('视频标识缺失，请刷新收藏夹后重试');
  if (!positiveId(folder)) throw new Error('收藏夹标识无效');
  await post('/x/v3/fav/resource/batch-del', { media_id: folder, resources: `${aid}:2` });
}

/** 复用原站移动／复制接口；由服务器校验收藏夹归属。 */
export async function transferFolderVideo(action: 'move' | 'copy', source: Folder, target: Folder, aid: BiliId): Promise<void> {
  if (!positiveId(aid)) throw new Error('视频标识缺失，请刷新收藏夹后重试');
  const from = positiveId(source.id), to = positiveId(target.id);
  if (!from || !to || String(from) === String(to) || source.kind || target.kind) throw new Error('请选择自己的其他收藏夹');
  const n = await nav();
  const mid = decimalId(positiveId(n.mid));
  if (!n.isLogin || !mid || decimalId(source.mid) !== mid || decimalId(target.mid) !== mid) throw new Error('请选择自己的其他收藏夹');
  await post(`/x/v3/fav/resource/${action}`, { src_media_id: from, tar_media_id: to, mid, resources: `${aid}:2`, platform: 'web' });
}

export const folderPlayUrl = (f: Folder) => `https://www.bilibili.com/list/ml${f.id}?sid=${f.id}`;

export interface FollowMedia {
  seasonId: BiliId;
  title: string;
  cover: string;
  badge: string;
  progress: string;
  indexShow: string;
  url: string;
  status: 0 | 1 | 2 | 3;
}

/** 追番（type=1）/ 追剧（type=2）列表，支持按状态筛选（0 全部 / 1 想看 / 2 在看 / 3 看过）。 */
export async function followedMedia(
  kind: 'bangumi' | 'cinema',
  page = 1,
  followStatus: 0 | 1 | 2 | 3 = 0,
  refreshLogin = false,
): Promise<{ list: FollowMedia[]; total: number; more: boolean; mid: BiliId } | null> {
  const n = await nav(refreshLogin);
  if (!n?.isLogin || !n.mid || !positiveId(n.mid)) return null;
  const ps = 15;
  const params: Record<string, string | number> = { vmid: n.mid, type: kind === 'cinema' ? 2 : 1, pn: page, ps };
  if (followStatus) params.follow_status = followStatus;
  const data = await getJSON<{ list?: any[] | null; total?: number }>(
    '/x/space/bangumi/follow/list',
    params,
    AbortSignal.timeout(12_000),
  );
  const raw = Array.isArray(data?.list) ? data.list : [];
  const list: FollowMedia[] = raw.map((x) => {
    const seasonId = positiveId(x.season_id) ?? 0;
    const st = x.follow_status;
    return {
      seasonId,
      title: String(x.title || ''),
      cover: https(x.cover || x.square_cover || x.horizontal_cover_169 || x.horizontal_cover_1610 || ''),
      badge: String(x.badge || x.badge_info?.text || ''),
      progress: String(x.progress || ''),
      indexShow: String(x.new_ep?.index_show || ''),
      url: https(x.url) || (seasonId ? `https://www.bilibili.com/bangumi/play/ss${seasonId}` : ''),
      status: (st === 1 || st === 2 || st === 3 ? st : 0) as 0 | 1 | 2 | 3,
    };
  }).filter((x) => x.title && x.url);
  const total = Number(data?.total) || 0;
  return { list, total, more: raw.length > 0 && (total > 0 ? page * ps < total : raw.length >= ps), mid: n.mid };
}
