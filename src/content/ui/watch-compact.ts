/**
 * Compact watch viewport detection: detects QQ Browser pop-out mini windows, document picture-in-picture, and other compact windows so the watch page automatically collapses the fixed top bar, keeping it from covering the video.
 */
export interface CompactViewportMetrics {
  innerWidth: number;
  innerHeight: number;
  isPiP: boolean;
  playerRect?: { width: number; height: number; top: number } | null;
}

export const COMPACT_MAX_WIDTH = 680;
export const COMPACT_MAX_HEIGHT = 520;
const PLAYER_DOMINANT_MAX_HEIGHT = 620;

/**
 * 自动识别 QQ 浏览器「弹出窗口」小窗、文档画中画（Document PiP）及其他紧凑小窗播放页：
 * 当视口过小或播放器占据紧凑窗口主体时自动收起固定顶栏，避免 72px 顶栏遮挡视频画面。
 */
export function isCompactWatchViewport(m: CompactViewportMetrics): boolean {
  if (m.isPiP) return true;
  if (m.innerWidth <= 0 || m.innerHeight <= 0) return false;
  if (m.innerHeight <= COMPACT_MAX_HEIGHT || m.innerWidth <= COMPACT_MAX_WIDTH) return true;
  const p = m.playerRect;
  if (
    p
    && m.innerHeight <= PLAYER_DOMINANT_MAX_HEIGHT
    && p.width >= m.innerWidth * 0.78
    && p.height >= m.innerHeight * 0.68
    && p.top >= -24
    && p.top <= 80
  ) {
    return true;
  }
  return false;
}
