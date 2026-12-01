import { describe, expect, it } from 'vitest';
import { parseClock, parseCount, parseCountText, parseDurationText } from '../../src/shared/parse';

describe('parse：B 站文本字段的解析', () => {
  it('parseCountText 严格解析，解析不到 null；parseCount 只认开头就是数字的字段，否则 0', () => {
    expect(parseCountText('12.3万')).toBe(123000);
    expect(parseCountText('1.2亿')).toBe(120000000);
    expect(parseCountText('播放 5万')).toBe(50000);
    expect(parseCountText('abc')).toBeNull();
    expect(parseCountText('')).toBeNull();
    expect(parseCount(null)).toBe(0);
    expect(parseCount('55.8万')).toBe(558000);
    expect(parseCount(' 198 ')).toBe(198);
    expect(parseCount('播放 5万')).toBe(0);
    expect(parseCount('-1万')).toBe(0);
  });

  it('parseDurationText 严格：秒必须两位；parseClock 宽松：按冒号段累加', () => {
    expect(parseDurationText('10:00')).toBe(600);
    expect(parseDurationText('1:02:03')).toBe(3723);
    expect(parseDurationText('10:0')).toBeNull();
    expect(parseDurationText('')).toBeNull();
    expect(parseClock('10:00')).toBe(600);
    expect(parseClock('1:02:03')).toBe(3723);
    expect(parseClock('')).toBe(0);
    expect(parseClock(undefined)).toBe(0);
  });
});
