/**
 * Ad-chapter recognition and interval merging (shared by the content script and background): matches ad/sponsor/promo chapter titles by exact whole-string equality
 * (normal chapters that merely discuss ads are not skipped) and validates the time intervals. Merging requires the same CID, a cross-source duration deviation within the API-agreed 2 seconds,
 * and merges overlapping fragments into one segment; unskipping releases the whole segment.
 */
export interface SponsorSegment { cid: string; start: number; end: number; duration: number }
export interface SponsorRange { start: number; end: number }
// Match the entire chapter title so discussions about ads play normally.
const adTitle = /^(?:广告(?:时间|环节|插播|推广)?|恰饭(?:时间|环节)?|本期赞助|赞助(?:推广|环节)|商业推广|商务推广)$/u;

export function parseSponsorChapters(raw: unknown, cid: string, duration: number): SponsorSegment[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((point): SponsorSegment[] => {
    if (!point || typeof point.content !== 'string') return [];
    const title = point.content.trim().replace(/^(?:【(.+)】|\[(.+)\])$/u, '$1$2').trim();
    const { from: start, to: end } = point;
    if (!adTitle.test(title) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start
      || (duration > 0 && end > duration)) return [];
    return [{ cid, start, end, duration }];
  });
}

/** CID 必须一致；换源后时长偏差超过接口约定的 2 秒时不自动跳。合并重叠片段，撤销时一起放行。 */
export function sponsorRanges(segments: SponsorSegment[], cid: string, duration: number): SponsorRange[] {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const out: SponsorRange[] = [];
  for (const s of segments.filter((s) => s.cid === cid && s.end <= duration && (!s.duration || Math.abs(s.duration - duration) <= 2)).sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}
