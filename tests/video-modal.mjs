import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

const ext = resolve(process.env.SMOKE_EXT || 'dist'), out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/video-modal');
mkdirSync(out, { recursive: true });
const www = 'https://www.bilibili.com', bvid = 'BV1mdxN68E7F', other = 'BV1kuxM6bE2A';
const player = `<!doctype html><meta charset="utf-8"><title>测试播放页</title>
  <div class="bili-header">导航</div><div class="video-container-v1"><div class="left-container">
  <h1 class="video-title">分 P 视频</h1><div class="bpx-player-container"><div class="bpx-player-video-wrap">
  <video id="primary" muted loop playsinline preload="auto" src="/fixture.wav" tabindex="0"></video></div></div>
  <div id="commentapp"><input aria-label="写评论"><p>测试评论</p></div></div>
  <div class="right-container"><div class="video-pod"><button>P1 开篇</button><button>P2 进阶</button></div></div></div>
  <video id="secondary" muted playsinline preload="auto" src="/fixture.wav"></video>
  <script>addEventListener('message', event => {
    if (event.data === 'fixture:probe' && event.origin === 'https://untrusted.test') parent.postMessage('fixture:finished', event.origin);
  });</script>`;
const searchCard = (id, title) => `<div class="video-list-item"><div class="bili-video-card">
  <a href="${www}/video/${id}/"><div class="bili-video-card__image" style="aspect-ratio:16/9;background:#555;position:relative">
  <div class="bili-watch-later" style="position:absolute;top:8px;right:8px;width:28px;height:28px"></div></div>
  <h3 class="bili-video-card__info--tit">${title}</h3></a></div></div>`;
const search = `<!doctype html><meta charset="utf-8"><style>.video-list{display:grid;grid-template-columns:repeat(4,1fr);gap:20px}</style>
  <div class="search-content"><div class="search-page-video"><div class="video-list">
  ${searchCard(bvid, '其他视频')}${searchCard(other, '映间搜索目标')}</div></div></div>`;
// One minute of actual seekable PCM silence keeps browser media events and paused state observable.
const wav = Buffer.alloc(44 + 8000 * 60, 128);
wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40);

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-video-modal-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true, viewport: { width: 1440, height: 900 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
try {
  await installMocks(ctx);
  let blocked = false;
  await ctx.route(www + '/video/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: blocked && new URL(route.request().url()).searchParams.get('margin_modal') === '1'
      ? '<!doctype html><title>Player unavailable</title>' : player }));
  await ctx.route(www + '/fixture.wav', route => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? '');
    const headers = { 'accept-ranges': 'bytes' };
    if (!range) return route.fulfill({ contentType: 'audio/wav', headers, body: wav });
    const start = Number(range[1]), end = Math.min(range[2] ? Number(range[2]) : wav.length - 1, wav.length - 1);
    if (start > end) return route.fulfill({ status: 416, headers: { ...headers, 'content-range': 'bytes */' + wav.length } });
    return route.fulfill({ status: 206, contentType: 'audio/wav',
      headers: { ...headers, 'content-range': 'bytes ' + start + '-' + end + '/' + wav.length }, body: wav.subarray(start, end + 1) });
  });
  await ctx.route('https://search.bilibili.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: search }));
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const settings = { intro: false, theme: 'dark', bg: { mode: 'off' }, hoverPreview: false, footprint: false, weather: false, favDirect: true };
  const configure = overrides => worker.evaluate(value => chrome.storage.local.set({ 'margin:settings': value }), { ...settings, ...overrides });
  await configure({});
  const page = await ctx.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const cdp = await ctx.newCDPSession(page), worlds = new Map();
  cdp.on('Runtime.executionContextCreated', ({ context }) => worlds.set(context.id, context));
  cdp.on('Runtime.executionContextDestroyed', ({ executionContextId }) => worlds.delete(executionContextId));
  cdp.on('Runtime.executionContextsCleared', () => worlds.clear());
  await cdp.send('Runtime.enable');
  const isolated = async expression => {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const world = [...worlds.values()].find(w => w.auxData?.frameId === frameTree.frame.id && w.origin === worker.url().split('/').slice(0, 3).join('/'));
    assert.ok(world, 'top-level content script execution context');
    const result = await cdp.send('Runtime.evaluate', { contextId: world.id, expression, returnByValue: true, includeCommandLineAPI: true });
    assert(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const layer = page.locator('.vm-layer'), iframe = layer.locator('iframe'), frame = page.frameLocator('iframe.vm-frame');
  const ready = async () => {
    await frame.locator('html.margin-modal-frame').waitFor({ state: 'attached' });
    await layer.locator('.vm-loading').waitFor({ state: 'hidden' });
    assert.ok(await frame.locator('#primary').evaluate(v => v.readyState >= v.HAVE_METADATA && !v.error));
  };
  const pauseState = async expected => {
    const video = frame.locator('#primary');
    await video.evaluate((el, state) => new Promise((resolve, reject) => {
      if (el.paused === state) return resolve();
      const timer = setTimeout(() => reject(new Error('unexpected media pause state')), 4000);
      el.addEventListener(state ? 'pause' : 'play', () => { clearTimeout(timer); resolve(); }, { once: true });
    }), expected);
    assert.equal(await video.evaluate(el => el.paused), expected);
  };
  const closed = async () => {
    await layer.waitFor({ state: 'hidden' });
    assert.equal(await layer.getAttribute('data-state'), 'closed');
    assert.equal(await iframe.count(), 0);
  };
  await page.goto(www + '/');
  const card = page.locator('.home-grid .card:not(.sk)').first(), cover = card.locator('.cover'), play = card.locator('.card-play');
  await cover.hover();
  const listeners = `[...(getEventListeners(window).message || []), ...(getEventListeners(window).keydown || []), ...(getEventListeners(document).keydown || []),
    ...(getEventListeners(document).focusin || []), ...(getEventListeners(document)['margin:radius'] || [])].map(x => x.listener)`;
  // Attribute registrations to the button's synchronous open/restore handler, excluding lazy home work.
  const captureListeners = selector => isolated(`(() => {
    const button = document.querySelector('#margin-root').shadowRoot.querySelector(${JSON.stringify(selector)});
    const original = EventTarget.prototype.addEventListener;
    globalThis.modalListeners ??= new Set();
    button.addEventListener('click', () => {
      EventTarget.prototype.addEventListener = function(type, listener, options) {
        if ((this === window && ['message','keydown'].includes(type)) || (this === document && ['keydown','focusin','margin:radius'].includes(type))) {
          modalListeners.add(listener);
        }
        return original.call(this, type, listener, options);
      };
    }, { capture: true, once: true });
    button.addEventListener('click', () => { EventTarget.prototype.addEventListener = original; }, { once: true });
    return true;
  })()`);
  await captureListeners('.home-grid .card:not(.sk) .card-play');
  const pages = ctx.pages().length;
  await play.click(); await ready();
  const modalBvid = new URL(await iframe.getAttribute('src')).pathname.split('/')[2];
  await ctx.route('https://api.bilibili.com/x/web-interface/view?bvid=' + modalBvid, route =>
    route.fulfill({ json: { code: 0, data: { pages: [{ page: 1, cid: 321 }] } },
      headers: { 'access-control-allow-origin': www, 'access-control-allow-credentials': 'true' } }));
  await ctx.route('https://api.bilibili.com/x/player/wbi/v2?**', route => route.fulfill({
    headers: { 'access-control-allow-origin': 'https://www.bilibili.com', 'access-control-allow-credentials': 'true' },
    json: { code: 0, data: { cid: 321, view_points: [{ from: 5, to: 15, content: '广告' }] } },
  }));
  await configure({ sponsorSkip: true, privacyExternal: true });
  const modalVideo = frame.locator('#primary');
  await modalVideo.evaluate(async v => { v.currentTime = 5; await v.play(); });
  await frame.locator('#margin-sponsor-notice button').waitFor();
  assert.ok(await modalVideo.evaluate(v => v.currentTime >= 15));
  await modalVideo.evaluate(v => { v.pause(); v.currentTime = 0; });
  await configure({});
  assert.equal(page.url(), www + '/'); assert.equal(ctx.pages().length, pages);
  assert.equal(await iframe.getAttribute('referrerpolicy'), 'strict-origin-when-cross-origin');
  assert.equal(await iframe.getAttribute('sandbox'), 'allow-scripts allow-same-origin');
  assert.equal(await frame.locator('#margin-bg, #margin-watch-top, #margin-root').count(), 0);
  assert.equal(await frame.locator('.bili-header').isHidden(), true);
  assert.equal(await frame.locator('#commentapp p').textContent(), '测试评论');
  assert.equal(await frame.locator('.video-pod button').count(), 2);
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflowY), 'hidden');
  assert.ok(await isolated('modalListeners.size >= 4'), 'message and focus listeners were installed during open');
  await frame.locator('#primary').evaluate(v => v.play());
  await frame.locator('#secondary').evaluate(v => v.play());
  await frame.locator('html[data-margin-theme="dark"]').waitFor({ state: 'attached' });
  await page.screenshot({ path: join(out, 'modal-dark.png') });
  await configure({ theme: 'light', rtxCompat: true, hdrEnhance: true, hdrStrength: 'vivid' });
  await frame.locator('html.margin-rtx-compat[data-margin-theme="light"]').waitFor({ state: 'attached' });
  await frame.locator('.m-hdr-fallback[data-hdr-strength="vivid"], .m-hdr-canvas:not([hidden])').first().waitFor({ state: 'attached' });
  await page.screenshot({ path: join(out, 'modal-light.png') });
  await configure({});
  await frame.locator('html[data-margin-theme="dark"]:not(.margin-rtx-compat)').waitFor({ state: 'attached' });
  assert.equal(await frame.locator('.m-hdr-canvas, .m-hdr-fallback').count(), 0);
  await layer.locator('.vm-ctrl-min').click(); await pauseState(true);
  assert.equal(await frame.locator('#secondary').evaluate(v => v.paused), false);
  const box = await layer.locator('.vm-panel').boundingBox();
  assert.ok(box.x > 900 && box.y > 600 && box.width < 420 && box.height < 160, 'minimized dock in the bottom right');
  await captureListeners('.vm-mini-restore');
  await layer.locator('.vm-mini-restore').click(); await pauseState(false);
  await frame.locator('#primary').evaluate(v => v.pause());
  await layer.locator('.vm-ctrl-min').click(); await captureListeners('.vm-mini-restore'); await layer.locator('.vm-mini-restore').click();
  // Wait for the report to reach the parent queue before testing a synchronous popup click.
  await iframe.evaluate(el => {
    window.sawSeekReport = false;
    function report(event) {
      const state = event.data?.position;
      if (event.source === el.contentWindow && event.origin === 'https://www.bilibili.com' &&
          event.data?.type === 'margin:modal-state' && state?.p === 2 && state.t === 45) {
        window.sawSeekReport = true; window.removeEventListener('message', report);
      }
    }
    window.addEventListener('message', report);
  });
  await frame.locator('#primary').evaluate(v => {
    history.replaceState(null, '', location.pathname + '?p=2&margin_modal=1&tracking=drop');
    v.currentTime = 45;
    return new Promise(resolve => v.addEventListener('seeked', resolve, { once: true }));
  });
  await page.waitForFunction(() => window.sawSeekReport);
  assert.equal(await frame.locator('#primary').evaluate(v => v.paused), true, 'manual pause survives restore');
  await iframe.evaluate(el => { window.detachedPlayer = el; });
  await isolated('globalThis.originalOpen = window.open; window.open = () => null; true');
  await layer.locator('.vm-ctrl-max').click();
  assert.equal(await layer.getAttribute('data-state'), 'open'); assert.equal(await iframe.count(), 1);
  await isolated('window.open = originalOpen; true');
  const modalUrl = new URL(await iframe.getAttribute('src'));
  const [tab] = await Promise.all([ctx.waitForEvent('page'), layer.locator('.vm-ctrl-max').click()]);
  await tab.waitForURL(www + modalUrl.pathname + '?p=2&t=45');
  assert.equal(await tab.evaluate(() => window.opener), null);
  await closed();
  assert.deepEqual(await page.evaluate(() => [detachedPlayer.src, detachedPlayer.isConnected]), ['about:blank', false]);
  assert.equal(await isolated(`${listeners}.filter(f => modalListeners.has(f)).length`), 0, 'open and restore listeners removed');
  assert.ok(await play.evaluate(el => el.getRootNode().activeElement === el));
  await tab.close();

  await cover.click({ button: 'right' });
  await page.getByRole('menuitem', { name: '在当前窗口播放', exact: true }).click();
  await ready();
  await frame.locator('#primary').evaluate(v => { v.src = '/missing-media'; });
  await layer.getByRole('button', { name: '在新标签页打开', exact: true }).waitFor();
  assert.equal(await iframe.count(), 0, 'a failed player cannot continue with audio behind the fallback');
  await layer.locator('.vm-ctrl-close').click(); await closed();
  await page.locator('.top [aria-label="收藏"]').click();
  const drawer = page.getByRole('dialog', { name: '收藏夹', exact: true });
  const fav = drawer.locator('.fav-grid .card:not(.sk)').first();
  await fav.hover(); await fav.locator('.card-play').click(); await ready();
  await frame.getByLabel('写评论').press('Escape');
  assert.equal(await layer.getAttribute('data-state'), 'open', 'editing keeps the modal open');
  await frame.locator('#primary').press('Escape'); await closed();
  assert.equal(await drawer.isVisible(), true);
  assert.equal(await fav.locator('.card-play').evaluate(el => el.getRootNode().activeElement === el), true);
  await fav.locator('.card-play').click(); await ready();
  await layer.locator('.vm-ctrl-min').click();
  await layer.locator('.vm-mini-restore').press('Escape'); await closed();
  assert.equal(await drawer.isVisible(), true, 'Escape on the dock closes the player and preserves its source drawer');
  await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'hidden' });

  await page.goto(www + '/video/' + bvid + '/');
  await page.locator('#margin-watch-top .top').waitFor();
  await page.locator('#primary').evaluate(v => v.play());
  await page.locator('.top [aria-label="收藏"]').click(); await fav.hover(); await fav.locator('.card-play').click();
  await ready(); assert.equal(await page.locator('#primary').evaluate(v => v.paused), true, 'host playback paused');
  await layer.locator('.vm-ctrl-close').click(); await closed();

  // Disable only the watch redesign. The search and space hosts still present their card controls.
  await page.goto('about:blank');
  await configure({ pageOff: ['watch'] });
  await page.goto('https://space.bilibili.com/2/video');
  const space = page.locator('#margin-root .grid .card:not(.sk)').first();
  await space.hover(); await space.locator('.card-play').click(); await ready();
  await frame.locator('#primary').evaluate(v => v.play());
  await layer.locator('.vm-ctrl-min').click(); await pauseState(true);
  await page.screenshot({ path: join(out, 'space-minimized.png') });
  await layer.locator('.vm-mini-restore').click(); await pauseState(false);
  await layer.locator('.vm-ctrl-close').click(); await closed();

  await page.goto('https://search.bilibili.com/video?keyword=' + encodeURIComponent('映间搜索目标'));
  const native = page.locator('.bili-video-card').first();
  const searchPlay = native.locator('.margin-search-play');
  await native.hover(); await searchPlay.waitFor();
  const [a, b] = await Promise.all([searchPlay.boundingBox(), native.locator('.bili-watch-later').boundingBox()]);
  assert.ok(a && b && (a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y));
  await native.locator('a').evaluate((el, href) => { el.href = href; }, www + '/video/' + other + '/?p=3');
  await searchPlay.click(); await ready();
  assert.equal(new URL(await iframe.getAttribute('src')).pathname, '/video/' + other + '/');
  assert.equal(new URL(await iframe.getAttribute('src')).searchParams.get('p'), '3');
  await frame.locator('#primary').evaluate(v => v.play());
  await layer.locator('.vm-ctrl-min').click(); await pauseState(true);
  await layer.locator('.vm-mini-restore').click(); await pauseState(false);
  await frame.locator('#primary').press('Escape'); await closed();
  await native.locator('a').evaluate((el, href) => { el.href = href; }, www + '/video/' + bvid + '/');
  await page.locator('#margin-search-exact input').check();
  const exact = page.locator('#margin-search-exact-results li').first();
  await exact.hover(); await exact.locator('.margin-search-play').click(); await ready();
  await layer.locator('.vm-ctrl-close').click(); await closed();

  blocked = true;
  await exact.hover(); await exact.locator('.margin-search-play').click();
  const retry = layer.getByRole('button', { name: '在新标签页打开', exact: true });
  await retry.waitFor({ timeout: 12000 });
  assert.equal(await iframe.count(), 0);
  assert.ok(await layer.getByRole('status').innerText());
  const [fallbackTab] = await Promise.all([ctx.waitForEvent('page'), retry.click()]);
  await fallbackTab.waitForURL(www + '/video/' + other + '/');
  await closed(); await fallbackTab.close();

  blocked = false;
  await ctx.route('https://untrusted.test/', route => route.fulfill({ contentType: 'text/html',
    body: `<!doctype html><iframe src="${www}/video/${bvid}/?margin_modal=1"></iframe>` }));
  await page.goto('https://untrusted.test/');
  const embedded = page.frameLocator('iframe');
  await embedded.locator('#primary').evaluate(v => v.readyState >= 1 ? undefined :
    new Promise(resolve => v.addEventListener('loadedmetadata', resolve, { once: true })));
  const replies = await page.evaluate(async () => {
    const child = document.querySelector('iframe').contentWindow, origin = 'https://www.bilibili.com';
    const modal = [];
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('third-party iframe did not receive the fixture probe')), 5000);
      function receive(event) {
        if (event.source !== child || event.origin !== origin) return;
        if (event.data?.type?.startsWith('margin:modal-')) modal.push(event.data.type);
        if (event.data === 'fixture:finished') { clearTimeout(timer); window.removeEventListener('message', receive); resolve(); }
      }
      window.addEventListener('message', receive);
      child.postMessage({ type: 'margin:modal-hello', nonce: crypto.randomUUID() }, origin);
      child.postMessage('fixture:probe', origin);
    });
    return modal;
  });
  assert.deepEqual(replies, []);
  assert.equal(await embedded.locator('.margin-modal-frame, #margin-watch-top, #margin-root, #margin-bg').count(), 0);
  assert.equal(await embedded.locator('.bili-header').isVisible(), true);
  assert.deepEqual(errors, []);
  console.log('PASS video modal playback, cross-origin bridge, canonical navigation, focus, teardown and blocked-player fallback');
} finally {
  await ctx.close();
}
