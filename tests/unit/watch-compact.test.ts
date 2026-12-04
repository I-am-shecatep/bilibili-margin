import { describe, it, expect } from 'vitest';
import { isCompactWatchViewport } from '../../src/content/ui/watch-compact';

describe('isCompactWatchViewport（小窗 / 弹出窗口自动识别）', () => {
  it('文档画中画（Document PiP）始终识别为小窗', () => {
    expect(isCompactWatchViewport({ innerWidth: 1200, innerHeight: 800, isPiP: true })).toBe(true);
  });

  it('QQ 浏览器等典型小窗尺寸直接识别为紧凑窗口', () => {
    expect(isCompactWatchViewport({ innerWidth: 420, innerHeight: 260, isPiP: false })).toBe(true);
    expect(isCompactWatchViewport({ innerWidth: 640, innerHeight: 360, isPiP: false })).toBe(true);
    expect(isCompactWatchViewport({ innerWidth: 854, innerHeight: 480, isPiP: false })).toBe(true);
    expect(isCompactWatchViewport({ innerWidth: 680, innerHeight: 620, isPiP: false })).toBe(true);
  });

  it('稍大的弹出窗口若播放器贴顶占据主体区域，也识别为紧凑窗口', () => {
    expect(isCompactWatchViewport({
      innerWidth: 960,
      innerHeight: 580,
      isPiP: false,
      playerRect: { width: 880, height: 495, top: 0 },
    })).toBe(true);
  });

  it('桌面常规及宽屏窗口不误触发', () => {
    expect(isCompactWatchViewport({
      innerWidth: 1280,
      innerHeight: 720,
      isPiP: false,
      playerRect: { width: 1120, height: 600, top: 64 },
    })).toBe(false);
    expect(isCompactWatchViewport({
      innerWidth: 1440,
      innerHeight: 900,
      isPiP: false,
      playerRect: { width: 820, height: 460, top: 160 },
    })).toBe(false);
    expect(isCompactWatchViewport({
      innerWidth: 1024,
      innerHeight: 768,
      isPiP: false,
      playerRect: { width: 680, height: 400, top: 140 },
    })).toBe(false);
  });

  it('已滚出顶部的播放器不误触发紧凑模式', () => {
    expect(isCompactWatchViewport({
      innerWidth: 960,
      innerHeight: 580,
      isPiP: false,
      playerRect: { width: 900, height: 500, top: -120 },
    })).toBe(false);
  });
});
