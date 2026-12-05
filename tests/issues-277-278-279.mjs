import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

const ext = resolve(process.env.SMOKE_EXT || 'dist');
const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/issues-277-278-279');
mkdirSync(out, { recursive: true });
const videoUrl = 'https://www.bilibili.com/video/BV1test/';
const rpid = '324186774464';
const root = '324186774460';
const checks = [], errors = [];
const fixture = `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0}.video-container-v1{width:920px;margin:auto;display:flex;gap:24px}
  .left-container{width:560px}.right-container{flex:1}
  .video-info-meta{width:290px}.video-info-detail-list .item{width:100px}
  #playerWrap{height:520px;position:relative}
  #bilibili-player-placeholder,#bilibili-player{position:absolute;inset:0}
  #bilibili-player-placeholder{background:#ddd;box-shadow:0 4px 12px #999}
  #bilibili-player-placeholder-bottom{position:absolute;bottom:0;width:100%;height:48px}
  #bilibili-player-placeholder-bottom-left{width:80%;height:100%;background:rgba(0,0,0,.04)}
  .bpx-player-container,.bpx-player-primary-area{height:100%}
  .bpx-player-primary-area{display:flex;flex-direction:column}
  .bpx-player-video-area{flex:1 1 0%;position:relative;background:#161618;overflow:hidden}
  .bpx-player-video-perch{display:flex;flex:0 0 auto}
  video{display:block;width:100%;height:100%;aspect-ratio:9/16;background:#36363b}
  .bpx-player-sending-area{flex:0 0 48px}
  .bpx-player-sending-bar{height:100%;background:#eee}
  .video-toolbar-container{min-height:60px}
  #before-comments{height:720px}#commentapp{min-height:1200px}
</style></head><body><div id="app"><div class="video-container-v1">
  <div class="left-container">
    <div class="video-info-container"><h1 class="video-title">竖屏视频</h1>
      <div class="video-info-meta"><div class="video-info-detail-list">
        <span class="item">播放 300</span><span class="item">弹幕 20</span><span class="item">投稿时间</span>
      </div></div>
    </div>
    <div id="playerWrap">
      <div id="bilibili-player-placeholder"><div id="bilibili-player-placeholder-top"></div>
        <div id="bilibili-player-placeholder-bottom"><div id="bilibili-player-placeholder-bottom-left"></div></div>
      </div>
      <div id="bilibili-player"><div class="bpx-player-container" data-screen="normal">
        <div class="bpx-player-primary-area">
          <div class="bpx-player-video-area"><div class="bpx-player-video-perch"><div class="bpx-player-video-wrap"><video muted></video></div></div></div>
          <div class="bpx-player-sending-area"><div class="bpx-player-sending-bar">发送弹幕</div></div>
        </div>
        <div class="bpx-player-control-bottom-right">
          <button class="bpx-player-ctrl-web">网页全屏</button><button class="bpx-player-ctrl-wide">宽屏</button>
        </div>
      </div></div>
    </div>
    <div class="video-toolbar-container">互动栏</div><div id="before-comments"></div>
    <div id="commentapp"></div>
  </div>
  <div class="right-container"><div class="up-panel-container">UP 主</div></div>
</div></div><script>
  const player = document.querySelector('.bpx-player-container');
  Object.defineProperty(document.querySelector('video'), 'readyState', { value: 1 });
  player.querySelector('.bpx-player-ctrl-web').onclick = () => { player.dataset.screen = 'web'; };
  player.querySelector('.bpx-player-ctrl-wide').onclick = () => { player.dataset.screen = 'wide'; };
  const comments = document.querySelector('#commentapp');
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    const list = document.createElement('bili-comments');
    list.textContent = '原生评论区';
    comments.append(list);
    observer.disconnect();
  });
  observer.observe(comments);
</script></body></html>`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-issues-277-278-279-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true, viewport: { width: 1440, height: 900 }, locale: 'zh-CN', reducedMotion: 'reduce',
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

try {
  await installMocks(context, url => {
    const endpoint = new URL(url);
    if (endpoint.pathname === '/x/emote/user/panel/web') return { code: 0, data: { packages: [{ id: 1, text: '默认', emote: [{ text: '[支持]', url: '//i0.hdslb.com/yes.png' }] }] } };
    if (endpoint.pathname === '/x/v2/reply/detail') {
      assert.equal(endpoint.searchParams.get('root'), rpid);
      return { code: 0, data: { root: { rpid_str: rpid, content: { emote: { '[限定]': { url: '//i0.hdslb.com/special.png' } } } } } };
    }
    if (endpoint.pathname === '/x/msgfeed/reply') return {
    code: 0, data: { cursor: { is_end: true }, items: [{
      id: 1, user: { mid: 7, nickname: '测试用户' }, reply_time: Math.floor(Date.now() / 1000),
      item: { type: 'reply', business_id: 1, subject_id: '12345', root_id: root, source_id: rpid, uri: videoUrl,
        title: '竖屏视频', source_content: '这是一条新回复[限定][未知]', target_reply_content: '原文[支持]', target_id: root, like_state: 1 },
    }] },
    };
  });
  await context.route('https://www.bilibili.com/video/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }));
  await context.addCookies([{ name: 'bili_jct', value: 'reply-test-csrf', domain: '.bilibili.com', path: '/' }]);
  const posts = [];
  const reactions = [];
  await context.route('https://api.bilibili.com/x/v2/reply/action', async route => {
    const request = route.request();
    reactions.push(Object.fromEntries(new URLSearchParams(request.postData())));
    assert.equal(request.method(), 'POST');
    await route.fulfill({ json: reactions.length === 1 ? { code: -1, message: '请重试' } : { code: 0, data: {} },
      headers: { 'access-control-allow-origin': 'https://message.bilibili.com', 'access-control-allow-credentials': 'true' } });
  });
  await context.route('https://api.bilibili.com/x/v2/reply/add', async route => {
    const request = route.request();
    posts.push({ method: request.method(), form: Object.fromEntries(new URLSearchParams(request.postData())) });
    const json = posts.length === 1 ? { code: -1, message: '请重试' }
      : { code: 0, data: { reply: { rpid_str: '99', content: { message: posts.at(-1).form.message } } } };
    await route.fulfill({ json, headers: {
      'access-control-allow-origin': 'https://message.bilibili.com', 'access-control-allow-credentials': 'true',
    } });
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const patchSettings = patch => worker.evaluate(async value => {
    const key = 'margin:settings';
    const current = await chrome.storage.local.get(key);
    await chrome.storage.local.set({ [key]: { ...current[key], ...value } });
  }, patch);
  await patchSettings({
    intro: false, weather: false, footprint: false, bg: { mode: 'off' }, theme: 'dark',
    autoWeb: false, wide: false, watchHeaderHide: true, headerStatic: false, watchCard: false, rtxCompat: false,
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const screenshot = name => page.screenshot({ path: join(out, `${name}.png`) });
  const watchApp = page.locator('#margin-watch-top .app.wt');
  const go = url => page.goto(url, { waitUntil: 'domcontentloaded' });
  await go(videoUrl);
  await watchApp.locator('.top').waitFor();
  const readPortrait = () => page.evaluate(() => {
    const rect = sel => document.querySelector(sel).getBoundingClientRect();
    const style = sel => getComputedStyle(document.querySelector(sel));
    const bar = rect('.bpx-player-sending-area'), player = rect('#playerWrap'), toolbar = rect('.video-toolbar-container');
    const items = [...document.querySelectorAll('.video-info-detail-list .item')];
    return {
      barHeight: bar.height, barBottom: bar.bottom, playerBottom: player.bottom, toolbarTop: toolbar.top,
      placeholder: style('#bilibili-player-placeholder-bottom-left').backgroundColor,
      shadow: style('#bilibili-player-placeholder').boxShadow,
      radius: style('.video-info-detail-list').borderRadius,
      rows: new Set(items.map(item => item.getBoundingClientRect().top)).size,
    };
  });
  const assertSendingBarFits = ({ barHeight, barBottom, playerBottom, toolbarTop }, mode) => {
    assert(barHeight >= 46 && barBottom <= playerBottom && barBottom <= toolbarTop,
      `${mode}: ${JSON.stringify({ barHeight, barBottom, playerBottom, toolbarTop })}`);
  };
  const portrait = await readPortrait();
  assertSendingBarFits(portrait, 'normal');
  assert.equal(portrait.placeholder, 'rgba(0, 0, 0, 0)');
  assert.equal(portrait.shadow, 'none');
  assert.equal(portrait.rows, 2);
  assert.equal(portrait.radius, '14px');
  await patchSettings({ watchHdLayout: true });
  const hd = page.locator('html.margin-watch-hd-active');
  await hd.waitFor({ state: 'attached' });
  assertSendingBarFits(await readPortrait(), 'HD split');
  await patchSettings({ watchHdLayout: false });
  await hd.waitFor({ state: 'detached' });
  await screenshot('portrait');
  const rtx = page.locator('html.margin-rtx-compat');
  await patchSettings({ rtxCompat: true });
  await rtx.waitFor({ state: 'attached' });
  assertSendingBarFits(await readPortrait(), 'RTX compatibility');
  await patchSettings({ rtxCompat: false });
  await rtx.waitFor({ state: 'detached' });
  checks.push('portrait sending bar with RTX compatibility off and on, transparent placeholder, and wrapped metadata');

  const menu = watchApp.locator('.fm');
  for (const theme of ['dark', 'light']) {
    await patchSettings({ theme });
    await page.locator(`#margin-watch-top .app.wt[data-theme="${theme}"]`).waitFor();
    await menu.locator('.fm-bar').click();
    await watchApp.locator('.fm[data-open="true"] .fm-item').first().waitFor();
    const colors = await menu.evaluate(el => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const luminance = color => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const values = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(n => n / 255);
        const linear = values.map(n => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
      };
      return {
        bg: luminance(getComputedStyle(el.querySelector('.fm-ink')).backgroundColor),
        text: luminance(getComputedStyle(el.querySelector('.fm-item')).color),
      };
    });
    assert(theme === 'dark' ? colors.bg < 0.2 && colors.text > 0.6 : colors.bg > 0.6 && colors.text < 0.2, JSON.stringify(colors));
    assert((Math.max(colors.bg, colors.text) + 0.05) / (Math.min(colors.bg, colors.text) + 0.05) >= 4.5, JSON.stringify(colors));
    await screenshot(`quick-menu-${theme}`);
    await menu.locator('.fm-bar').click();
  }
  checks.push('expanded quick menu follows both themes with contrast ≥ 4.5:1');

  await watchApp.locator('.hd-settings').click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  await dialog.getByRole('tab', { name: '搜索与顶栏', exact: true }).click();
  await dialog.getByRole('switch', { name: '顶栏固定在页面顶部', exact: true }).click();
  await page.locator('html.margin-header-static').waitFor({ state: 'attached' });
  await dialog.getByRole('tab', { name: '播放页', exact: true }).click();
  const autoHide = dialog.getByRole('switch', { name: '顶栏下滚自动隐藏', exact: true });
  assert(await autoHide.isDisabled());
  assert(await autoHide.evaluate(el => !!el.closest('[data-off]')));
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.evaluate(() => scrollTo({ top: 500, behavior: 'instant' }));
  const watch = await watchApp.evaluate(el => {
    const menuRect = el.querySelector('.fm').getBoundingClientRect();
    return {
      bottom: el.querySelector('.top').getBoundingClientRect().bottom,
      menuLeft: menuRect.left, menuBottom: innerHeight - menuRect.bottom,
      hidden: el.hasAttribute('data-header-hidden') || document.documentElement.classList.contains('margin-watch-header-hidden'),
    };
  });
  assert(watch.bottom <= 0 && !watch.hidden, JSON.stringify(watch));
  assert(Math.abs(watch.menuLeft - 16) <= 1 && Math.abs(watch.menuBottom - 16) <= 1, JSON.stringify(watch));
  await screenshot('static-watch');

  await go('https://www.bilibili.com/');
  const home = page.locator('#margin-root .app.home.header-static');
  await home.locator('.home-grid .card:not(.sk)').first().waitFor();
  await home.evaluate(el => { el.scrollTop = 260; });
  await page.waitForFunction(() => {
    const app = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.app.home');
    return app?.querySelector('.top').getBoundingClientRect().bottom <= 0;
  });
  assert(await home.evaluate(el => {
    const hero = el.querySelector('.hero-search');
    return !el.classList.contains('hs-away') && !hero.classList.contains('hs-away') && getComputedStyle(hero).visibility === 'visible';
  }));

  await go('https://message.bilibili.com/#/reply');
  const message = page.locator('#margin-root .app');
  const nav = message.locator('.ms-nav');
  await nav.waitFor();
  assert.equal(await nav.evaluate(el => getComputedStyle(el).top), '24px');
  await patchSettings({ headerStatic: false });
  await page.locator('#margin-root .app:not(.header-static) .ms-nav').waitFor();
  assert.equal(await nav.evaluate(el => getComputedStyle(el).top), '96px');
  checks.push('static header persists, disables auto-hide, and updates watch, home, and message layouts');

  const row = message.locator('.ms-row.reply');
  await row.locator('.ms-text img[alt="[限定]"]').waitFor();
  assert.match(await row.locator('.ms-text').innerText(), /\[未知\]/);
  await row.locator('.ms-quote img[alt="[支持]"]').waitFor();
  const liked = row.getByRole('button', { name: '已点赞', exact: true });
  const unliked = row.getByRole('button', { name: '点赞', exact: true });
  await Promise.all([page.waitForResponse(r => r.url().endsWith('/x/v2/reply/action')), liked.click()]);
  await liked.click();
  await unliked.click();
  await liked.waitFor();
  assert.deepEqual(reactions, ['0','0','1'].map(action => ({ type: '1', oid: '12345', rpid, action, csrf: 'reply-test-csrf' })));
  const original = row.locator('a.ms-act.ghost').and(row.getByRole('link', { name: '查看原评论', exact: true }));
  assert.equal(await original.getAttribute('href'), `${videoUrl}#reply${rpid}`);
  assert.equal(await original.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  const reply = row.locator('.ms-reply-btn');
  assert.equal(await reply.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  await reply.click();
  const input = row.getByRole('textbox', { name: '回复 @测试用户' });
  await input.fill('草稿');
  await input.press('Escape');
  await input.waitFor({ state: 'detached' });
  assert.equal(await reply.getAttribute('aria-expanded'), 'false');
  await reply.click();
  await input.fill('  谢谢回复！  ');
  await input.press('Home');
  for (let i = 0; i < 6; i++) await input.press('ArrowRight');
  await row.getByRole('button', { name: '表情', exact: true }).click();
  await row.getByRole('button', { name: '[支持]', exact: true }).click();
  const send = row.locator('.ms-reply-box button[type="submit"]');
  assert.notEqual(await send.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  await screenshot('inline-reply-open');
  await input.press('Control+Enter');
  await row.getByRole('status').filter({ hasText: '请重试' }).waitFor();
  await input.locator('img[alt="[支持]"]').waitFor();
  await send.click();
  await row.locator('.ms-replied img[alt="[支持]"]').waitFor();
  await input.waitFor({ state: 'detached' });
  const expectedPost = { method: 'POST', form: {
    type: '1', oid: '12345', root, parent: rpid, message: '谢谢回复[支持]！', plat: '1', csrf: 'reply-test-csrf',
  } };
  assert.deepEqual(posts, [expectedPost, expectedPost]);
  await screenshot('inline-reply');
  checks.push('reply actions preserve ghost and solid fills, and inline reply handles Escape, failure, and retry');

  await patchSettings({ autoWeb: true, wide: true, watchHeaderHide: false });
  await go(await original.getAttribute('href'));
  await page.locator('#commentapp bili-comments').waitFor();
  const seek = await page.evaluate(() => ({
    screen: document.querySelector('.bpx-player-container').dataset.screen,
    y: scrollY, commentTop: document.getElementById('commentapp').getBoundingClientRect().top,
  }));
  assert.equal(seek.screen, 'normal');
  assert(seek.y > 4 && Math.abs(seek.commentTop - 96) <= 1, JSON.stringify(seek));
  await screenshot('reply-jump');
  checks.push('comment hash loads the lazy comment area and leaves the player out of fullscreen');

  assert.deepEqual(errors, []);
  checks.forEach(check => console.log('PASS ' + check));
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ checks, errors }, null, 2));
  await context.close();
}
