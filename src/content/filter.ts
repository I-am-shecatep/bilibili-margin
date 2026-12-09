/**
 * MARGIN · Unified data shape and rule compilation for filterable content: FilterTarget is the normalized shape shared by all data sources,
 * and compileFilter / compileDynFilter compile block keywords (plain text + /regex/), uploaders, view counts, and duration thresholds into a predicate executed by FilterRuntime.
 */
import type { BiliId } from '../shared/json';
import type { Filters } from '../shared/settings';

/** 所有可过滤内容的统一形状；拿不到的字段必须是 null/undefined，不能当作 0 */
export interface FilterTarget {
  title: string;
  author?: string | null;
  mid?: BiliId | null;
  /** 播放量；未知时为 null/undefined */
  views?: number | null;
  /** 秒；未知时为 null/undefined */
  duration?: number | null;
  /** 接口明确标记的广告 */
  ad?: boolean;
  /** 视频标签（播放页下方那种）；未知时为 null/undefined */
  tags?: readonly string[] | null;
  /** 用来查标签缓存 */
  bvid?: string | null;
}

/** 返回 true 表示保留 */
export type Predicate = (t: FilterTarget) => boolean;

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;

/**
 * Compile mixed plain-text + `/regex/` keywords into one fast matcher:
 * all plain keywords collapse into a single case-insensitive alternation RegExp
 * executed in one native Irregexp pass with zero per-item `.toLowerCase()` allocations.
 */
function compileKeywordMatcher(keywords: readonly string[]): ((s: string) => boolean) | null {
  const plain: string[] = [];
  const regexes: RegExp[] = [];
  for (const k of keywords) {
    const t = k.trim();
    if (!t) continue;
    const m = /^\/(.+)\/([a-z]*)$/.exec(t);
    if (m) {
      try {
        regexes.push(new RegExp(m[1], m[2].includes('i') ? m[2] : `${m[2]}i`));
      } catch { /* ignore invalid user regex individually */ }
    } else {
      plain.push(t.replace(ESCAPE_RE, '\\$&'));
    }
  }
  let plainRe: RegExp | null = null;
  if (plain.length) {
    try {
      plainRe = new RegExp(plain.join('|'), 'i');
    } catch {
      for (const p of plain) {
        try { regexes.push(new RegExp(p, 'i')); } catch { /* ignore */ }
      }
    }
  }
  if (!plainRe && !regexes.length) return null;
  return (s: string) => {
    if (!s) return false;
    if (plainRe !== null && plainRe.test(s)) return true;
    for (let i = 0; i < regexes.length; i++) {
      const re = regexes[i];
      // Reset lastIndex so /g or /y user patterns remain deterministic across calls.
      re.lastIndex = 0;
      if (re.test(s)) return true;
    }
    return false;
  };
}

function compileUps(ups: readonly string[]): { mids: Set<string>; names: Set<string> } {
  const mids = new Set<string>();
  const names = new Set<string>();
  for (const u of ups) {
    const t = u.trim();
    if (/^\d+$/.test(t)) mids.add(t.replace(/^0+(?=\d)/, ''));
    else if (t) names.add(t.toLowerCase());
  }
  return { mids, names };
}

export function compileFilter(f: Filters): Predicate {
  const matchKw = compileKeywordMatcher(f.keywords);
  const { mids, names } = compileUps(f.ups);
  const hasMids = mids.size > 0;
  const hasNames = names.size > 0;
  if (!matchKw && !hasMids && !hasNames && f.minViews <= 0 && f.minDuration <= 0) return () => true;
  return (t) => {
    // Run O(1) numeric and UP lookups before scanning title and video tags.
    if (f.minViews > 0 && t.views != null && t.views < f.minViews) return false;
    // 0 / null 都按「未知时长」放行；和旧版逐项过滤的行为一致
    if (f.minDuration > 0 && t.duration != null && t.duration > 0 && t.duration < f.minDuration) return false;
    if (hasMids && t.mid != null && mids.has(String(t.mid))) return false;
    if (hasNames && t.author && names.has(t.author.toLowerCase())) return false;
    if (matchKw) {
      if (matchKw(t.title)) return false;
      const tags = t.tags;
      if (tags) {
        for (let i = 0; i < tags.length; i++) if (matchKw(tags[i])) return false;
      }
    }
    return true;
  };
}

/**
 * 动态过滤（v0.47.2，GitHub #8：装了扩展后油猴的动态净化用不了）：
 * 沿用设置里首页的「屏蔽关键词 / 屏蔽 UP」，匹配动态正文、标题、视频标题和转发的原动态。
 */
export interface DynLike { author: string; mid: BiliId; title?: string; text?: string; video?: { title: string; bvid?: string } | null; article?: { title: string } | null; orig?: DynLike | null }
export function compileDynFilter(f: Filters, tagsOf?: (bvid: string) => readonly string[] | undefined): (d: DynLike) => boolean {
  const matchKw = compileKeywordMatcher(f.keywords);
  const { mids, names } = compileUps(f.ups);
  const hasMids = mids.size > 0;
  const hasNames = names.size > 0;
  if (!matchKw && !hasMids && !hasNames) return () => true;
  const upOk = (d: DynLike) =>
    (!hasMids || !mids.has(String(d.mid))) && (!hasNames || !names.has(String(d.author).toLowerCase()));
  if (!matchKw) return (d) => upOk(d) && (!d.orig || upOk(d.orig));
  const matchesDyn = (d: DynLike): boolean => {
    if (d.title && matchKw(d.title)) return true;
    if (d.text && matchKw(d.text)) return true;
    if (d.video?.title && matchKw(d.video.title)) return true;
    if (d.video?.bvid && tagsOf) {
      const tags = tagsOf(d.video.bvid);
      if (tags) {
        for (let i = 0; i < tags.length; i++) if (matchKw(tags[i])) return true;
      }
    }
    if (d.article?.title && matchKw(d.article.title)) return true;
    return !!d.orig && matchesDyn(d.orig);
  };
  return (d) => upOk(d) && (!d.orig || upOk(d.orig)) && !matchesDyn(d);
}
