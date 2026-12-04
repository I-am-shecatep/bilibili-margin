import { describe, it, expect } from 'vitest';
import { parseSpaceMedal } from '../../src/content/api/space';
import { canEnableWatchHd } from '../../src/content/ui/watch-hd';

describe('parseSpaceMedal（个人空间粉丝勋章解析）', () => {
  it('解析佩戴中的粉丝勋章名称、等级、跳转 UID 与 24 位整型色值', () => {
    expect(parseSpaceMedal({
      show: true,
      wear: true,
      medal: {
        target_id: 400978729,
        level: 27,
        medal_name: '小总包',
        medal_color: 6850801,
        medal_color_start: 398668,
        medal_color_end: 6850801,
        medal_color_border: 6850801,
        guard_level: 0,
        light_status: 1,
      },
    })).toEqual({
      name: '小总包',
      level: 27,
      targetId: 400978729,
      color: '#06154c',
      colorEnd: '#6888f1',
      colorBorder: '#6888f1',
      guardLevel: 0,
      lit: true,
    });
  });

  it('未佩戴、未展示或等级无效时返回 null', () => {
    expect(parseSpaceMedal({ show: true, wear: false, medal: { medal_name: '小总包', level: 27 } })).toBeNull();
    expect(parseSpaceMedal({ show: false, wear: true, medal: { medal_name: '小总包', level: 27 } })).toBeNull();
    expect(parseSpaceMedal({ show: true, wear: true, medal: { medal_name: '', level: 27 } })).toBeNull();
    expect(parseSpaceMedal({ show: true, wear: true, medal: { medal_name: '小总包', level: 0 } })).toBeNull();
    expect(parseSpaceMedal(null)).toBeNull();
  });

  it('兼容十六进制色值与熄灭状态（light_status = 0）', () => {
    expect(parseSpaceMedal({
      show: true,
      wear: true,
      medal: {
        target_id: 0,
        level: 12,
        medal_name: '夜航',
        medal_color: '#fb7299',
        light_status: 0,
      },
    })).toMatchObject({
      name: '夜航',
      level: 12,
      targetId: '',
      color: '#fb7299',
      colorEnd: '#fb7299',
      colorBorder: '#fb7299',
      lit: false,
    });
  });
});

describe('canEnableWatchHd（播放页 HD 分栏布局激活条件）', () => {
  const base = {
    enabled: true,
    innerWidth: 1440,
    screen: 'normal',
    fullscreen: false,
    webscreen: false,
    compact: false,
    listening: false,
    hasContainers: true,
  };

  it('开启开关且处于 ≥1024px 普通播放页时激活', () => {
    expect(canEnableWatchHd(base)).toBe(true);
    expect(canEnableWatchHd({ ...base, innerWidth: 1024 })).toBe(true);
  });

  it('关闭开关、窄视口、宽屏、网页全屏、全屏、小窗或听歌模式时不激活', () => {
    expect(canEnableWatchHd({ ...base, enabled: false })).toBe(false);
    expect(canEnableWatchHd({ ...base, innerWidth: 1023 })).toBe(false);
    expect(canEnableWatchHd({ ...base, screen: 'wide' })).toBe(false);
    expect(canEnableWatchHd({ ...base, screen: 'web' })).toBe(false);
    expect(canEnableWatchHd({ ...base, fullscreen: true })).toBe(false);
    expect(canEnableWatchHd({ ...base, webscreen: true })).toBe(false);
    expect(canEnableWatchHd({ ...base, compact: true })).toBe(false);
    expect(canEnableWatchHd({ ...base, listening: true })).toBe(false);
    expect(canEnableWatchHd({ ...base, hasContainers: false })).toBe(false);
  });
});
