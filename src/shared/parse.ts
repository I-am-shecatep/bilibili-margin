/** B 站文本字段的解析（播放量 / 时长）：卡片、过滤器和接口归一化共用，别处不要再手写正则 */
/** 从「12.3万」「1.2亿」「1234」这类文本解析播放量；解析不到返回 null */
export function parseCountText(text: string | null | undefined): number | null {
  if (!text) return null;
  const s = String(text).replace(/\s+/g, ' ');
  const m = s.match(/(\d+(?:\.\d+)?)\s*(万|亿)?/);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * (m[2] === '万' ? 1e4 : m[2] === '亿' ? 1e8 : 1));
}

/** 从「[h:]m:ss」解析秒数；解析不到返回 null */
export function parseDurationText(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = String(text).match(/(?:(\d+):)?(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1] || 0), mm = Number(m[2]), ss = Number(m[3]);
  if (!Number.isFinite(h + mm + ss)) return null;
  return h * 3600 + mm * 60 + ss;
}

/**
 * 同上但只认"开头就是数字"的字段（接口自带的计数字段，如动态卡片的 play、App 推荐的封面标签），
 * 前面带文字的（"播放 5万"）按解析不到处理；解析不到按 0 算。
 */
export function parseCount(text: string | null | undefined): number {
  const m = String(text ?? '').trim().match(/^(\d+(?:\.\d+)?)\s*(万|亿)?/);
  return m ? Math.round(Number(m[1]) * (m[2] === '万' ? 1e4 : m[2] === '亿' ? 1e8 : 1)) : 0;
}

/** 宽松版时长：按冒号段累加（"10:00" → 600，"1:02:03" → 3723），解析不到按 0 算；给接口自带的时长字段用 */
export function parseClock(text: string | null | undefined): number {
  return String(text ?? '').split(':').reduce((acc, part) => acc * 60 + (Number(part) || 0), 0);
}
