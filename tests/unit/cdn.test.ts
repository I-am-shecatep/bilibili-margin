import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const script = readFileSync(new URL('../../public/cdn.js', import.meta.url), 'utf8');
const api = 'https://api.bilibili.com/x/player/wbi/playurl';
const host = 'upos-sz-mirrorali.bilivideo.com';
const backup = 'https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/video.m4s?sign=xyz';
const raw = '{"dash":{"video":[{"baseUrl":"https://p.mcdn.bilivideo.cn/upgcxcode/main","backupUrl":[' + JSON.stringify(backup)
  + ']}]},"id":9223372036854775807,"unknown":[18446744073709551615,-0,9.000e+12],"cid":"9223372036854775807"}';

function install(body = raw, destination = host) {
  class XHR {
    readyState = 4;
    open(_method: string, _url: string) {}
    get responseText() { return body; }
    get response() { return body; }
  }
  const window = { fetch: async (_url: string) => new Response(body) };
  runInNewContext(script, { window, XMLHttpRequest: XHR, URL, Response, location: new URL('https://www.bilibili.com/'),
    sessionStorage: { getItem: () => null }, localStorage: { getItem: () => destination } });
  return { window, xhr: new XHR() };
}
describe('MAIN world playurl CDN', () => {
  it('fetch 和重复使用的 XHR 都只重写媒体地址，保留每个数字 token', async () => {
    const { window, xhr } = install();
    xhr.open('GET', api);
    const fetched = await (await window.fetch(api)).text();
    expect(xhr.responseText).toBe(fetched);
    expect(xhr.response).toBe(fetched);
    expect(fetched).toContain('"id":9223372036854775807,"unknown":[18446744073709551615,-0,9.000e+12],"cid":"9223372036854775807"');
    const stream = JSON.parse(fetched).dash.video[0];
    expect(stream.baseUrl).toBe('https://' + host + '/upgcxcode/video.m4s?sign=xyz');
    expect(stream.backupUrl).toEqual(['https://p.mcdn.bilivideo.cn/upgcxcode/main', backup]);
    xhr.open('GET', 'https://example.org/x/player/wbi/playurl');
    expect(xhr.response).toBe(raw);
  });

  it('检查请求协议、主机、凭据、完整路径，以及设置中的目标节点', async () => {
    const { window } = install();
    for (const url of [api.replace('https:', 'http:'), api.replace('.com/', '.com.example/'), api + '-other',
      api.replace('api.', 'user@api.'), 'https://www.bilibili.com/?next=/x/player/wbi/playurl']) {
      expect(await (await window.fetch(url)).text()).toBe(raw);
    }
    const foreign = install(raw, 'other-tenant.akamaized.net').window;
    expect(await (await foreign.fetch(api)).text()).toBe(raw);
  });

  it('不会从外部主机、带凭据的 URL 或明文 HTTP 地址复制签名和路径', async () => {
    for (const candidate of [backup.replace('https:', 'http:'), backup.replace('.com/', '.com.evil.test/'),
      backup.replace('https://', 'https://user:password@'), backup.replace('/upgcxcode/', '/other/')]) {
      const body = JSON.stringify({ durl: [{ url: candidate }] });
      expect(await (await install(body).window.fetch(api)).text()).toBe(body);
    }
  });
});
