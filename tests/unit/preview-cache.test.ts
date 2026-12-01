import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const api = vi.hoisted(() => ({ getJSON: vi.fn(), getWbi: vi.fn() }));
vi.mock('../../src/content/api/http', async (importOriginal) => ({ ...await importOriginal<object>(), ...api }));
beforeEach(() => { vi.resetModules(); api.getJSON.mockReset(); api.getWbi.mockReset(); });

afterEach(() => vi.useRealTimers());

describe('封面预览缓存', () => {
  it('CID 失败可重试，并合并成功请求', async () => {
    api.getJSON.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([{ cid: 10 }]);
    const { cidOf } = await import('../../src/content/api/play');
    expect(await cidOf('BV1')).toBe(0);
    expect(await Promise.all([cidOf('BV1'), cidOf('BV1')])).toEqual([10, 10]);
    expect(api.getJSON).toHaveBeenCalledTimes(2);
  });
  it('播放地址失败可重试，媒体失败后可换取新地址', async () => {
    api.getWbi.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ durl: [{ url: 'http://media/preview.mp4' }] });
    const { previewUrl, invalidatePreview } = await import('../../src/content/api/play');
    expect(await previewUrl('BV1', 10)).toBeNull();
    expect(await previewUrl('BV1', 10)).toBe('https://media/preview.mp4');
    await previewUrl('BV1', 10);
    expect(api.getWbi).toHaveBeenCalledTimes(2);
    invalidatePreview('BV1', 10);
    await previewUrl('BV1', 10);
    expect(api.getWbi).toHaveBeenCalledTimes(3);
  });
  it('renews a signed URL at its deadline and caps the lifetime of URLs without one', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    api.getWbi.mockResolvedValueOnce({ durl: [{ url: 'https://media/a.mp4?deadline=1002' }] })
      .mockResolvedValue({ durl: [{ url: 'https://media/b.mp4' }] });
    const { previewUrl } = await import('../../src/content/api/play');
    const [a, b] = await Promise.all([previewUrl('BV1', 1), previewUrl('BV1', 1)]);
    expect(a).toBe('https://media/a.mp4?deadline=1002');
    expect(a).toBe(b);
    expect(api.getWbi).toHaveBeenCalledTimes(1);
    vi.setSystemTime(1_002_000);
    expect(await previewUrl('BV1', 1)).toBe('https://media/b.mp4');
    vi.setSystemTime(1_302_000);
    await previewUrl('BV1', 1);
    expect(api.getWbi).toHaveBeenCalledTimes(3);
  });
  it('evicts old preview and CID entries and forwards a long CID unchanged', async () => {
    const id = '9223372036854775807';
    api.getJSON.mockResolvedValue([{ cid: id }]);
    api.getWbi.mockResolvedValue({ durl: [{ url: 'https://media/p.mp4' }] });
    const { previewUrl, cidOf } = await import('../../src/content/api/play');
    for (let i = 0; i < 200; i++) {
      const bvid = 'BV' + i;
      const cid = await cidOf(bvid);
      expect(cid).toBe(id);
      await previewUrl(bvid, cid);
    }
    await previewUrl('BV0', await cidOf('BV0'));
    expect(api.getWbi).toHaveBeenCalledTimes(201);
    expect(api.getJSON).toHaveBeenCalledTimes(201);
    expect(api.getWbi).toHaveBeenLastCalledWith('/x/player/wbi/playurl', expect.objectContaining({ bvid: 'BV0', cid: id }));
  });
});
