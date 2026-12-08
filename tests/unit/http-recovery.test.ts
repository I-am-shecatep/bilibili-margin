import { beforeEach, describe, expect, it, vi } from 'vitest';
const setGuard = vi.hoisted(() => vi.fn());
vi.mock('../../src/content/native-guard', () => ({ setGuard }));
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
const nav = { code: 0, data: { isLogin: true, wbi_img: { img_url: 'https://i0.hdslb.com/abcdefghijklmnopqrstuvwxyz012345.png', sub_url: 'https://i0.hdslb.com/012345abcdefghijklmnopqrstuvwxyz.png' } } };
beforeEach(() => { vi.resetModules(); vi.unstubAllGlobals(); setGuard.mockReset(); });

describe('API 错误与重试恢复', () => {
  it('HTML 响应提供可理解错误，下一次 GET 可以恢复', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('<!DOCTYPE html><html>blocked</html>')).mockResolvedValueOnce(json({ code: 0, data: ['ok'] }));
    vi.stubGlobal('fetch', fetcher);
    const { getJSON } = await import('../../src/content/api/http');
    await expect(getJSON('/test')).rejects.toThrow('非 JSON');
    await expect(getJSON('/test')).resolves.toEqual(['ok']);
  });
  it('签名信息请求失败不会永久缓存失败 Promise', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('<html>temporary</html>')).mockResolvedValueOnce(json(nav)).mockResolvedValueOnce(json({ code: 0, data: ['video'] }));
    vi.stubGlobal('fetch', fetcher);
    const { getWbi } = await import('../../src/content/api/http');
    await expect(getWbi('/x/space/wbi/arc/search', {})).rejects.toThrow('非 JSON');
    await expect(getWbi('/x/space/wbi/arc/search', {})).resolves.toEqual(['video']);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('签名 GET 的 HTTP 412 标记原生验证恢复路径', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json(nav)).mockResolvedValueOnce(new Response('blocked', { status: 412 })));
    const { getWbi } = await import('../../src/content/api/http');
    await expect(getWbi('/test', {})).rejects.toThrow('HTTP 412');
    expect(setGuard).toHaveBeenCalledWith(false);
  });
  it('签名字段缺失时下一次请求重新获取', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json({ code: 0, data: {} })).mockResolvedValueOnce(json(nav)).mockResolvedValueOnce(json({ code: 0, data: 1 })));
    const { getWbi } = await import('../../src/content/api/http');
    await expect(getWbi('/test', {})).rejects.toThrow('签名信息');
    await expect(getWbi('/test', {})).resolves.toBe(1);
  });
  it('https 只允许安全协议并升级协议相对和 http 地址', async () => {
    const { https } = await import('../../src/content/api/http');
    expect(https('//i0.hdslb.com/a.jpg')).toBe('https://i0.hdslb.com/a.jpg');
    expect(https('HTTP://i0.hdslb.com/a.jpg')).toBe('https://i0.hdslb.com/a.jpg');
    expect(https('javascript:alert(1)')).toBe('');
    expect(https('data:text/html,<script>')).toBe('');
    expect(https('/x/web-interface/nav')).toBe('/x/web-interface/nav');
  });
  it('并发相同无 signal 的 GET 去重，并在 -403 时刷新 WBI 密钥重试一次', async () => {
    let resolveFirst!: (r: Response) => void;
    const fetcher = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce(json(nav))
      .mockResolvedValueOnce(json({ code: -403, message: 'wbi expired' }))
      .mockResolvedValueOnce(json(nav))
      .mockResolvedValueOnce(json({ code: 0, data: 'retried-ok' }));
    vi.stubGlobal('fetch', fetcher);
    const { getJSON, getWbi } = await import('../../src/content/api/http');
    const p1 = getJSON('/dup', { a: 1 });
    const p2 = getJSON('/dup', { a: 1 });
    resolveFirst(json({ code: 0, data: 'shared' }));
    expect(await Promise.all([p1, p2])).toEqual(['shared', 'shared']);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(getWbi('/wbi-retry', {})).resolves.toBe('retried-ok');
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it('已中止的 signal 在请求 /nav 前立即拒绝，并发 -403 不破坏已刷新的新密钥', async () => {
    const controller = new AbortController();
    controller.abort();
    const abortedFetch = vi.fn();
    vi.stubGlobal('fetch', abortedFetch);
    const { getWbi } = await import('../../src/content/api/http');
    await expect(getWbi('/aborted', {}, controller.signal)).rejects.toThrow();
    expect(abortedFetch).not.toHaveBeenCalled();

    vi.resetModules();
    const navOld = { code: 0, data: { isLogin: true, wbi_img: { img_url: 'https://i0.hdslb.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png', sub_url: 'https://i0.hdslb.com/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png' } } };
    const navFresh = { code: 0, data: { isLogin: true, wbi_img: { img_url: 'https://i0.hdslb.com/cccccccccccccccccccccccccccccccc.png', sub_url: 'https://i0.hdslb.com/dddddddddddddddddddddddddddddddd.png' } } };
    let navCount = 0;
    let resolveSecond403!: (r: Response) => void;
    const wbiUrls: string[] = [];
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      if (url.includes('/x/web-interface/nav')) return Promise.resolve(json(++navCount === 1 ? navOld : navFresh));
      wbiUrls.push(url);
      if (wbiUrls.length === 1) return Promise.resolve(json({ code: -403, message: 'expired' }));
      if (wbiUrls.length === 2) return new Promise<Response>((r) => { resolveSecond403 = r; });
      return Promise.resolve(json({ code: 0, data: 'fresh-ok' }));
    }));
    const { getWbi: getWbiFresh } = await import('../../src/content/api/http');
    const r1 = getWbiFresh('/race', { n: 1 });
    const r2 = getWbiFresh('/race', { n: 2 });
    await vi.waitFor(() => expect(typeof resolveSecond403).toBe('function'));
    await expect(r1).resolves.toBe('fresh-ok');
    resolveSecond403(json({ code: -403, message: 'stale expired' }));
    await expect(r2).resolves.toBe('fresh-ok');
    expect(navCount).toBe(2);
  });
});
