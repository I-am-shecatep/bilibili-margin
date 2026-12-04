// 第三方扩展兼容测试（Gesturefy 鼠标手势 + Vimium 键盘导航）：
// 1. 接管页保持 body 可渲染，Gesturefy 的 [popover] 轨迹层与扩展协议 iframe 不被隐藏或移除；原站节点仍隐藏；
// 2. .app 层级不压盖扩展浮层（z-index <= 10000），Vimium 浮层在最上层；
// 3. document.scrollingElement 与 .app 建立防回环双向滚动桥，Vimium scroller.js 探测可滚并驱动 .app 滚动；
// 4. 右键拖动手势经过视频卡片时不误弹映间自定义菜单，原地右键仍正常弹出；
// 5. 尊重捕获阶段的 defaultPrevented（模拟 Vimium 消费 / 和播放页 x），未消费时 `/` 照常打开命令面板；
// 6. 页面释放时清理 #margin-scroll-spacer。
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installMocks } from './mocks.mjs';

const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/extension-compat');
mkdirSync(out, { recursive: true });
const ext = resolve(process.env.SMOKE_EXT || 'dist');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-ext-compat-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  viewport: { width: 1440, height: 900 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

const results = [];
const errors = [];

try {
  await installMocks(ctx);
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({
    'margin:settings': {
      intro: false, weather: false, footprint: false, bg: { mode: 'off' }, theme: 'dark',
      autoWeb: false, wide: false, speedKeys: true, cmdK: true,
    },
  }));

  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('https://www.bilibili.com/');
  await page.locator('#margin-root .home-grid .card:not(.sk)').first().waitFor();

  // 1) body 保持可渲染 + 原站元素隐藏 + Gesturefy popover & 扩展协议 iframe 保留并可见
  const overlayCheck = await page.evaluate(async () => {
    const native = document.createElement('div');
    native.id = 'native-bili-probe';
    native.textContent = 'native';
    document.body.append(native);

    const gestureOverlay = document.createElement('div');
    gestureOverlay.id = 'gesturefy-trace-probe';
    gestureOverlay.popover = 'manual';
    gestureOverlay.style.cssText = 'position:fixed;inset:0;margin:0;border:0;background:transparent;pointer-events:none';
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 300;
    gestureOverlay.append(canvas);
    document.body.append(gestureOverlay);
    gestureOverlay.showPopover();

    const gesturePopup = document.createElement('iframe');
    gesturePopup.id = 'gesturefy-popup-probe';
    gesturePopup.popover = 'manual';
    gesturePopup.src = 'chrome-extension://fake-gesturefy-id/popup.html';
    document.body.append(gesturePopup);

    const vimiumOverlay = document.createElement('div');
    vimiumOverlay.className = 'vimium-reset';
    vimiumOverlay.style.cssText = 'position:fixed;left:24px;top:24px;width:40px;height:20px;z-index:2147483647;background:#ff0';
    document.documentElement.append(vimiumOverlay);

    await new Promise((r) => setTimeout(r, 60));

    const app = document.getElementById('margin-root').shadowRoot.querySelector('.app');
    const appZ = Number(getComputedStyle(app).zIndex);
    const hit = document.elementFromPoint(32, 32);
    const res = {
      bodyDisplay: getComputedStyle(document.body).display,
      nativeDisplay: getComputedStyle(native).display,
      overlayConnected: gestureOverlay.isConnected,
      overlayRect: gestureOverlay.getBoundingClientRect().toJSON(),
      popupConnected: gesturePopup.isConnected,
      appZ,
      vimiumOnTop: hit === vimiumOverlay,
    };
    gestureOverlay.hidePopover();
    gestureOverlay.remove();
    gesturePopup.remove();
    vimiumOverlay.remove();
    native.remove();
    return res;
  });

  assert.notEqual(overlayCheck.bodyDisplay, 'none', 'body must remain rendered for Gesturefy/Vimium overlays');
  assert.equal(overlayCheck.nativeDisplay, 'none', 'native Bilibili children must remain hidden');
  assert.equal(overlayCheck.overlayConnected, true);
  assert(overlayCheck.overlayRect.width >= 100 && overlayCheck.overlayRect.height >= 100, JSON.stringify(overlayCheck));
  assert.equal(overlayCheck.popupConnected, true, 'native-guard must not remove extension-protocol / popover iframes');
  assert(overlayCheck.appZ <= 10000, `takeover .app z-index must stay <= 10000, got ${overlayCheck.appZ}`);
  assert.equal(overlayCheck.vimiumOnTop, true, 'Vimium z-index overlay must render above #margin-root .app');
  results.push('body stays rendered, Gesturefy popover/iframe survive, and Vimium overlay stacks above .app');

  // 2) Vimium scroller.js 双向滚动桥验证
  await page.waitForFunction(() => {
    const sp = document.getElementById('margin-scroll-spacer');
    const app = document.getElementById('margin-root')?.shadowRoot?.querySelector('.app');
    return !!sp && !!app && app.scrollHeight > app.clientHeight && parseFloat(sp.style.height) >= app.scrollHeight - 2;
  });

  const scrollCheck = await page.evaluate(async () => {
    const se = document.scrollingElement;
    const app = document.getElementById('margin-root').shadowRoot.querySelector('.app');
    const before = se.scrollTop;
    se.scrollBy({ top: 1, behavior: 'instant' });
    const movedForward = se.scrollTop !== before;
    se.scrollBy({ top: -1, behavior: 'instant' });
    const movedBack = se.scrollTop === before;
    const overflowY = getComputedStyle(se).overflowY;

    const waitSynced = async (read, target) => {
      const deadline = performance.now() + 600;
      while (Math.abs(read() - target) > 4 && performance.now() < deadline) {
        await new Promise((r) => setTimeout(r, 16));
      }
      // 落稳后再观察一拍，确认双向同步无震荡回弹
      await new Promise((r) => setTimeout(r, 80));
    };

    // 模拟 Vimium j/d 滚动 document.scrollingElement
    se.scrollBy({ top: 320, behavior: 'instant' });
    await waitSynced(() => app.scrollTop, 320);
    const appAfterWindowScroll = Math.round(app.scrollTop);

    // 模拟用户滚轮/内部代码直接滚动 .app，并检查双向同步无震荡回弹
    const maxApp = Math.max(0, app.scrollHeight - app.clientHeight);
    const targetApp = Math.min(620, maxApp);
    app.scrollTop = targetApp;
    await waitSynced(() => se.scrollTop, targetApp);
    const htmlAfterAppScroll = Math.round(se.scrollTop);
    const appStable = Math.round(app.scrollTop);

    return { overflowY, doesScroll: movedForward && movedBack, appAfterWindowScroll, targetApp, htmlAfterAppScroll, appStable };
  });

  assert.notEqual(scrollCheck.overflowY, 'hidden', 'html must allow vertical scroll for Vimium scroller');
  assert.equal(scrollCheck.doesScroll, true, 'Vimium doesScroll(document.scrollingElement) probe must succeed');
  assert(Math.abs(scrollCheck.appAfterWindowScroll - 320) <= 4, JSON.stringify(scrollCheck));
  assert(scrollCheck.targetApp > 360, JSON.stringify(scrollCheck));
  assert(Math.abs(scrollCheck.htmlAfterAppScroll - scrollCheck.targetApp) <= 4, JSON.stringify(scrollCheck));
  assert(Math.abs(scrollCheck.appStable - scrollCheck.targetApp) <= 4, JSON.stringify(scrollCheck));
  results.push('Vimium scrollingElement probe succeeds and stays bidirectionally synced with .app');

  // 3) 右键拖动手势经过视频卡片时不弹出 MARGIN 右键菜单；原地右键正常弹出
  await page.evaluate(() => {
    const app = document.getElementById('margin-root').shadowRoot.querySelector('.app');
    app.scrollTop = 0;
  });
  await page.waitForTimeout(80);
  const card = page.locator('#margin-root .home-grid .card:not(.sk)').first();
  const box = await card.boundingBox();
  assert(box, 'video card bounding box required');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // Linux/macOS Chromium 会在右键按下时立即派发原生 contextmenu（早于鼠标移动），
  // 真实手势扩展（如 Gesturefy）会在按下阶段 preventDefault 以便画轨迹；仅在按下瞬间屏蔽该早发事件，
  // 拖动结束后的 contextmenu 保持未 preventDefault，继续实测 gesture-guard 的拖动拦截。
  await page.evaluate(() => {
    window.__suppressPressMenu = (e) => { if (e.isTrusted) e.preventDefault(); };
    window.addEventListener('contextmenu', window.__suppressPressMenu, true);
  });
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.evaluate(() => {
    window.removeEventListener('contextmenu', window.__suppressPressMenu, true);
    delete window.__suppressPressMenu;
  });
  await page.mouse.move(cx + 48, cy + 12, { steps: 6 });
  await page.mouse.up({ button: 'right' });
  await page.evaluate(({ x, y }) => {
    const el = document.getElementById('margin-root').shadowRoot.querySelector('.home-grid .card:not(.sk)');
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, button: 2, clientX: x, clientY: y }));
  }, { x: cx + 48, y: cy + 12 });
  await page.waitForTimeout(60);
  const menuAfterDrag = await page.evaluate(() => !document.getElementById('margin-root').shadowRoot.querySelector('.cm').hidden);
  assert.equal(menuAfterDrag, false, 'right-button gesture drag over a card must not open MARGIN context menu');

  // 冷却过后原地右键点击应正常弹出
  await page.waitForTimeout(360);
  await page.mouse.move(cx, cy);
  await page.mouse.down({ button: 'right' });
  await page.mouse.up({ button: 'right' });
  await page.evaluate(({ x, y }) => {
    const el = document.getElementById('margin-root').shadowRoot.querySelector('.home-grid .card:not(.sk)');
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, button: 2, clientX: x, clientY: y }));
  }, { x: cx, y: cy });
  await page.waitForTimeout(60);
  const menuAfterClick = await page.evaluate(() => !document.getElementById('margin-root').shadowRoot.querySelector('.cm').hidden);
  assert.equal(menuAfterClick, true, 'normal in-place right-click must still open MARGIN context menu');
  await page.keyboard.press('Escape');
  results.push('right-button drag skips MARGIN card menu while in-place right-click still opens it');

  // 4) 模拟 Vimium 在 window 捕获阶段消费 `/`：命令面板不应抢占；放开后 `/` 正常打开
  await page.evaluate(() => {
    window.__vimiumSlash = (e) => { if (e.key === '/') e.preventDefault(); };
    window.addEventListener('keydown', window.__vimiumSlash, true);
  });
  await page.keyboard.press('/');
  await page.waitForTimeout(60);
  const paletteBlocked = await page.evaluate(() => document.getElementById('margin-root').shadowRoot.querySelector('.cp').dataset.open);
  assert.notEqual(paletteBlocked, 'true', 'command palette must yield when Vimium consumes /');

  await page.evaluate(() => { window.removeEventListener('keydown', window.__vimiumSlash, true); });
  await page.keyboard.press('/');
  await page.locator('#margin-root .cp[data-open="true"]').waitFor();
  await page.keyboard.press('Escape');
  results.push('single-key / yields to Vimium capture listeners and works normally otherwise');

  // 5) 释放事件应移除滚动桥占位节点
  await page.evaluate(() => document.dispatchEvent(new Event('margin:page-dispose')));
  assert.equal(await page.evaluate(() => !!document.getElementById('margin-scroll-spacer')), false);
  results.push('page dispose removes #margin-scroll-spacer cleanly');

  // 6) 播放页倍速键 x 尊重 Vimium 捕获阶段 defaultPrevented
  await page.goto('https://www.bilibili.com/video/BV1mdxN68E7F/');
  await page.locator('#margin-watch-top .top').waitFor({ state: 'attached' });
  await page.evaluate(() => {
    const v = document.createElement('video');
    v.playbackRate = 1;
    document.querySelector('.bpx-player-video-wrap')?.append(v);
    window.__vimiumClose = (e) => { if (e.key.toLowerCase() === 'x') e.preventDefault(); };
    window.addEventListener('keydown', window.__vimiumClose, true);
  });
  await page.keyboard.press('x');
  const rateBlocked = await page.evaluate(() => document.querySelector('.bpx-player-video-wrap video').playbackRate);
  assert.equal(rateBlocked, 1, 'watch speed key x must yield when Vimium consumes it');
  await page.evaluate(() => window.removeEventListener('keydown', window.__vimiumClose, true));
  await page.keyboard.press('x');
  const rateNormal = await page.evaluate(() => document.querySelector('.bpx-player-video-wrap video').playbackRate);
  assert(Math.abs(rateNormal - 0.9) < 0.01, `unblocked x should slow playback to 0.9x, got ${rateNormal}`);
  results.push('watch speed shortcut yields to Vimium defaultPrevented and works normally otherwise');

  assert.deepEqual(errors, []);
  results.forEach((r) => console.log('PASS ' + r));
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  await ctx.close();
}
