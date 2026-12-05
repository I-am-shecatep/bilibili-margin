import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installMocks } from './mocks.mjs';

const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/live-rank-theme');
mkdirSync(out, { recursive: true });
const extension = resolve(process.env.SMOKE_EXT || 'dist'), results = [], errors = [];
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-rank-theme-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true, args: ['--headless=new', '--no-sandbox', `--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  viewport: { width: 1440, height: 900 }, locale: 'zh-CN',
});
const luminance = value => {
  const rgb = value.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
};
try {
  await installMocks(context);
  await context.route('https://live.bilibili.com/3', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><html><head><meta charset="utf-8"><style>
    :root{--Ga9:#18191c;--Ga0:#f6f7f8;--Ga2:#e3e5e7;--text_white:#fff}body{margin:0}
    .app-body{display:grid;grid-template-columns:1fr 360px;gap:24px;margin:50px auto;width:1200px;padding-top:80px}
    #player-ctnr{height:540px;background:#000}#rank-list-vm{height:300px}#rank-list-ctnr-box{padding:16px}
    .tabs .tab-list{display:flex;gap:24px;padding-bottom:18px}.tabs .tab-list .item{color:var(--text3)}.tabs .tab-list .item.active{color:var(--Ga9)}
    .tabs.isThousand .item{color:var(--text_white)!important}.tabs.isThousand .item.active{color:#ffe9bd!important}
    .gift-rank-list-item{display:flex;gap:16px;align-items:center;height:44px;color:var(--Ga9)}.score{margin-left:auto}
    .guard-rank-cntr.thousand .list .item .uname .live-skin-main-a-text{color:var(--text_white)!important}
    .own{padding:10px;background:var(--Ga0);color:var(--Ga9)}.fans-medal{color:white;background:#a11a50;border-radius:3px;padding:2px 4px}
  </style></head><body><main class="app-body"><div id="player-ctnr"><video></video><div class="danmaku-test" style="color:rgb(255,255,0)">播放器弹幕</div></div><div id="gift-control-vm"><button class="gift-panel-switch" style="background-color:#f1f2f3"><i class="arrow"></i></button><button class="m-guard-ent"><span class="guard-info"><span class="title" style="color:#18191c">大航海</span></span></button><button class="m-recharge-ent"><span class="balance-info"><span class="title" style="color:#18191c">688</span></span></button></div><aside id="aside-area-vm">
    <section id="rank-list-vm" class="rank-list-section"><div id="rank-list-ctnr-box" class="rank-list-ctnr">
      <div class="tabs"><div class="tab-list"><span class="item active">高能榜</span><span class="item">大航海</span></div></div>
      <div class="rank-list-content guard-rank-cntr"><div class="list"><div class="item gift-rank-list-item"><span class="rank">1</span><span class="fans-medal">粉丝牌</span><span class="uname name"><a class="live-skin-main-a-text" href="https://space.bilibili.com/1">排行榜用户</a></span><span class="score">1280</span></div></div></div>
      <div class="own">我的排名</div>
    </div></section><div class="chat-history-panel"><div id="chat-history-list" style="background-color:#292929">聊天区</div></div></aside></main></body></html>` }));
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = await context.newPage(); page.on('pageerror', error => errors.push(error.message));
  for (const theme of ['dark', 'light']) {
    await worker.evaluate(theme => chrome.storage.local.set({ 'margin:settings': { intro: false, theme, bg: { mode: 'off' } } }), theme);
    await page.goto('https://live.bilibili.com/3');
    await page.locator('#margin-watch-top .top').waitFor();
    if (theme === 'dark') {
      const colors = await page.locator('#gift-control-vm button').evaluateAll(nodes => nodes.map(node => [
        getComputedStyle(node.querySelector('.title') || node).color,getComputedStyle(node).backgroundColor,
      ]));
      for (const [fg,bg] of colors) assert.ok((luminance(fg)+.05)/(luminance(bg)+.05)>=4.5, JSON.stringify(colors));
    }
    for (const skin of [false, true]) {
      await page.evaluate(skin => {
        document.querySelector('.tabs').classList.toggle('isThousand', skin);
        document.querySelector('.guard-rank-cntr').classList.toggle('thousand', skin);
        document.querySelector('#rank-list-ctnr-box').style.backgroundImage = skin ? 'linear-gradient(#ddd,#ccc)' : 'none';
      }, skin);
      const values = await page.evaluate(() => {
        const css = sel => getComputedStyle(document.querySelector(sel));
        return { background: css('.rank-list-ctnr').backgroundColor, image: css('.rank-list-ctnr').backgroundImage,
          texts: ['.tabs .active', '.tabs .item:not(.active)', '.gift-rank-list-item', '.uname a', '.own'].map(sel => ({ sel, color: css(sel).color, background: sel === '.own' ? css(sel).backgroundColor : css('.rank-list-ctnr').backgroundColor })),
          medal: css('.fans-medal').color, danmaku: css('.danmaku-test').color };
      });
      for (const text of values.texts) {
        const a = luminance(text.color), b = luminance(text.background);
        const contrast = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        assert(contrast >= 4.5, `${theme}/${skin} ${text.sel} contrast ${contrast.toFixed(2)}`);
      }
      assert.equal(values.image, 'none');
      assert.equal(values.medal, 'rgb(255, 255, 255)'); assert.equal(values.danmaku, 'rgb(255, 255, 0)');
      results.push({ theme, skin, values });
      await page.screenshot({ path: join(out, `${theme}-${skin}.png`) });
      console.log(`PASS ${theme} rank skin=${skin}`);
    }
  }
  // The native room mounts both scrolling panels after the player.
  await page.locator('.app-body').evaluate(main => main.insertAdjacentHTML('afterend', `
    <section id="sections-vm"><div class="room-feed trends" style="height:140px;overflow:auto">
      <ul class="new-tabs" style="background-color:#292929;border:1px solid #eee"><li>TA 的动态</li></ul>
      <div class="room-feed-content"><div class="bili-dyn-list__item" style="background-color:#292929">
        <article class="bili-dyn-item" style="height:190px;background-color:#292929"><img alt="直播封面"><div class="bili-dyn-card-video__body" style="background-color:#292929">直播标题</div></article>
      </div></div></div>
      <div class="room-info-cntr" style="background-color:#292929">
        <div class="announce-cntr" style="background-color:#292929"><p class="a-content-text" style="color:#2f3238">主播公告</p></div>
      </div></section>`));
  const setMaterial = async (glass, glassPreset, theme) => {
    await worker.evaluate(async patch => {
      const key = 'margin:settings', last = (await chrome.storage.local.get(key))[key];
      await chrome.storage.local.set({ [key]: { ...last, ...patch, bg: { mode: 'mesh' } } });
    }, { glass, glassPreset, theme });
    await page.locator(`html.margin-has-bg[data-margin-theme="${theme}"][data-margin-glass="${glass}"][data-margin-glass-preset="${glassPreset}"]`).waitFor();
  };
  for (const theme of ['light', 'dark']) {
    for (const [mode, preset] of [['soft','clear'], ['liquid','clear'], ['liquid','prism'], ['liquid','frost'], ['flat','clear']]) {
      await setMaterial(mode, preset, theme);
      const panels = await page.evaluate(() => {
        const css = s => getComputedStyle(document.querySelector(s));
        const feed = document.querySelector('.room-feed'); feed.scrollTop = 28;
        return {
          filter: css('.room-feed').backdropFilter, infoFilter: css('.room-info-cntr').backdropFilter,
          fill: css('.room-feed').backgroundColor, card: css('.bili-dyn-card-video__body').backgroundColor,
          nested: ['.new-tabs','.bili-dyn-list__item','.bili-dyn-item','.announce-cntr','#chat-history-list'].map(s => css(s).backgroundColor),
          border: css('.new-tabs').borderColor, scroll: feed.scrollTop, video: css('#player-ctnr video').backdropFilter,
          text: css('.a-content-text').color,
        };
      });
      assert.equal(panels.filter, panels.infoFilter);
      assert.equal(panels.filter === 'none', mode === 'flat');
      assert.equal(panels.fill.includes(' / '), mode !== 'flat');
      assert.match(panels.card, /^rgba\(/);
      assert.ok(panels.nested.every(c => c === 'rgba(0, 0, 0, 0)'));
      assert.notEqual(panels.border, 'rgb(238, 238, 238)');
      assert.equal(panels.scroll, 28);
      assert.equal(panels.video, 'none');
      assert.equal(panels.text, theme === 'dark' ? 'rgb(237, 237, 238)' : 'rgb(23, 24, 26)');
    }
    console.log(`PASS ${theme} live room materials, announcement text, nested cards and scrolling`);
  }
  // Bilibili expands the hovered rank list over the chat without moving the chat down.
  await page.addStyleTag({ content: `
    #rank-list-vm { position: relative; height: 96px; z-index: 0; }
    #rank-list-vm:hover { z-index: 799; }
    #rank-list-ctnr-box { position: absolute; inset: 0 0 auto; box-sizing: border-box; height: 96px; overflow: hidden; }
    #rank-list-vm:hover #rank-list-ctnr-box { height: 228px; }
    .chat-history-panel { position: relative; z-index: 9; height: 240px; }
  ` });
  const chat = page.locator('#chat-history-list');
  await chat.evaluate(el => {
    el.textContent = '弹幕与粉丝勋章 '.repeat(50);
    el.style.color = '#f09';
  });
  const rank = page.locator('#rank-list-ctnr-box');
  for (const theme of ['light', 'dark']) {
    await setMaterial('liquid', 'clear', theme);
    await rank.hover({ position: { x: 16, y: 16 } });
    const box = await rank.boundingBox(), chatBox = await chat.boundingBox();
    assert.ok(box && chatBox && box.y + box.height > chatBox.y + 30);
    // Only the overlapping interior can reveal chat text. Rounded edges and the
    // animated wallpaper outside the covered area can change between frames.
    const x = Math.ceil(Math.max(box.x, chatBox.x)) + 8;
    const y = Math.ceil(Math.max(box.y, chatBox.y)) + 4;
    const width = Math.floor(Math.min(box.x + box.width, chatBox.x + chatBox.width)) - x - 8;
    const height = Math.min(32, Math.floor(Math.min(box.y + box.height, chatBox.y + chatBox.height)) - y - 8);
    assert.ok(width > 0 && height > 0);
    assert.equal(await rank.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), { x, y }), true);
    assert.equal(await rank.evaluate(el => getComputedStyle(el).backgroundColor),
      theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(26, 26, 28)');
    const captureOverlap = () => page.screenshot({ clip: { x, y, width, height }, animations: 'disabled' });
    const rankBefore = await captureOverlap();
    await chat.evaluate(el => { el.style.visibility = 'hidden'; });
    const rankAfter = await captureOverlap();
    await chat.evaluate(el => { el.style.visibility = ''; });
    assert.ok(rankBefore.equals(rankAfter), `${theme}: messages are visible through the expanded rank panel`);
    await page.mouse.move(0, 0);
    assert.equal((await rank.boundingBox()).height, 96);
    assert.ok(await chat.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + 10, r.top + 10));
    }), 'chat should receive input again when the ranking collapses');
  }
  console.log('PASS expanded ranking masks chat in both themes and collapsed ranking releases the chat');
  await setMaterial('liquid', 'prism', 'dark');
  await page.emulateMedia({ contrast: 'more' });
  assert.equal(await page.locator('.room-feed').evaluate(e => getComputedStyle(e).backdropFilter), 'none');
  assert.deepEqual(errors, []);
} finally { writeFileSync(join(out, 'results.json'), JSON.stringify({ results, errors }, null, 2)); await context.close(); }
