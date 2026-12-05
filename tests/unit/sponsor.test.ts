import { describe, expect, it } from 'vitest';
import { parseSponsorChapters, sponsorRanges } from '../../src/shared/sponsor';

const chapter = (content: string, from = 10, to = 20) => ({ content, from, to });
describe('Bilibili chapter skipping', () => {
  it('matches explicit ad titles and preserves discussions and unmarked chapters', () => {
    const chapters = ['【广告】', '广告史', '没有广告', '如何关闭广告', '评测', '感谢赞助', '广告时间'];
    expect(parseSponsorChapters(chapters.map(title => chapter(title)), '101', 60)).toHaveLength(2);
  });
  it('rejects invalid dates, negative positions and out-of-bounds ranges', () => {
    expect(parseSponsorChapters([null, chapter('广告', -1), chapter('广告', 20, 10),
      chapter('广告', 0, 61), chapter('广告', NaN)], '101', 60)).toEqual([]);
    expect(parseSponsorChapters(null, '101', 60)).toEqual([]);
  });
  it('isolates parts and replacement media and merges overlapping ranges for undo', () => {
    const data = parseSponsorChapters([chapter('恰饭'), chapter('广告', 18, 25)], '101', 60);
    expect(sponsorRanges(data, '102', 60)).toEqual([]);
    expect(sponsorRanges(data, '101', 90)).toEqual([]);
    expect(sponsorRanges(data, '101', 60)).toEqual([{ start: 10, end: 25 }]);
  });
});
