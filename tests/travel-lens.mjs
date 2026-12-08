import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

const ext = resolve(process.env.SMOKE_EXT || 'dist');
const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/travel-lens');
mkdirSync(out, { recursive: true });

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-travel-lens-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  viewport: { width: 1440, height: 960 },
  deviceScaleFactor: 2,
  locale: 'zh-CN',
  args: ['--headless=new', '--no-sandbox', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

const errors = [];
const results = [];

try {
  await installMocks(ctx);
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const set = (patch) => sw.evaluate(async (p) => {
    const k = 'margin:settings';
    const cur = (await chrome.storage.local.get(k))[k] || {};
    await chrome.storage.local.set({
      [k]: {
        intro: false,
        weather: false,
        footprint: false,
        uiEffects: true,
        reduceMotion: false,
        bg: { mode: 'off' },
        ...cur,
        ...p,
      },
    });
  }, patch);

  const page = ctx.pages()[0];
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));

  // Instrument rAF counter on page to strictly verify 0 rAF when idle (bg mode='off')
  await ctx.addInitScript(() => {
    let count = 0;
    const orig = window.requestAnimationFrame.bind(window);
    window.__marginRafCount = () => count;
    window.requestAnimationFrame = (cb) => {
      count++;
      return orig(cb);
    };
  });

  const paintBackdrop = (host, theme) => page.evaluate(({ host, theme }) => {
    const app = document.querySelector(host)?.shadowRoot?.querySelector('.app');
    if (!app) return;
    let bg = app.querySelector('.lens-test-backdrop');
    if (!bg) {
      bg = document.createElement('div');
      bg.className = 'lens-test-backdrop';
      app.prepend(bg);
    }
    bg.style.cssText = `position:fixed;inset:0;z-index:0;pointer-events:none;background:${
      theme === 'dark'
        ? 'radial-gradient(circle at 24% 18%, #1d5a7a 0%, transparent 46%), radial-gradient(circle at 78% 12%, #3d2c5e 0%, transparent 44%), linear-gradient(125deg, #0d1620 0%, #152536 52%, #1d1a2c 100%)'
        : 'radial-gradient(circle at 24% 18%, #c6e2f7 0%, transparent 48%), radial-gradient(circle at 78% 12%, #f4dcc6 0%, transparent 46%), linear-gradient(125deg, #edf2f7 0%, #f5efe7 52%, #e6eef5 100%)'
    }`;
  }, { host, theme });

  const hasVisibleCanvasPixels = (selector, staticSel) => page.evaluate(({ sel, staticSel }) => {
    const sr = document.querySelector('#margin-root')?.shadowRoot;
    const canvas = sr?.querySelector(sel);
    const host = canvas?.parentElement;
    const staticEl = staticSel ? sr?.querySelector(staticSel) : null;
    const staticCs = staticEl ? getComputedStyle(staticEl) : null;
    if (!canvas || getComputedStyle(canvas).display === 'none' || canvas.width <= 0 || canvas.height <= 0) {
      return {
        visible: false,
        nonZero: 0,
        width: canvas?.width ?? 0,
        height: canvas?.height ?? 0,
        hostActive: !!host?.hasAttribute('data-lens-active'),
        staticVis: staticCs?.visibility ?? null,
      };
    }
    const ctx2d = canvas.getContext('2d');
    const data = ctx2d.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonZero = 0;
    for (let i = 3; i < data.length; i += 16) {
      if (data[i] > 18) nonZero++;
    }
    const rect = canvas.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    return {
      visible: true,
      nonZero,
      width: canvas.width,
      height: canvas.height,
      extendsTop: +(hostRect.top - rect.top).toFixed(1),
      extendsBottom: +(rect.bottom - hostRect.bottom).toFixed(1),
      hostActive: !!host.hasAttribute('data-lens-active'),
      staticVis: staticCs?.visibility ?? null,
    };
  }, { sel: selector, staticSel });

  const assertIdleZeroRaf = async (label) => {
    await page.waitForTimeout(180);
    const before = await page.evaluate(() => window.__marginRafCount());
    await page.waitForTimeout(320);
    const after = await page.evaluate(() => window.__marginRafCount());
    assert.equal(after - before, 0, `${label}: expected strictly 0 rAF while settled, got ${after - before}`);
  };

  for (const [theme, preset] of [
    ['dark', 'clear'],
    ['dark', 'prism'],
    ['light', 'clear'],
    ['light', 'prism'],
  ]) {
    await set({ theme, glass: 'liquid', glassPreset: preset, bg: { mode: 'off' } });
    await page.goto('https://www.bilibili.com/', { waitUntil: 'domcontentloaded' });
    const root = page.locator('#margin-root');
    await root.locator('.top .et[data-material="lens"]').waitFor();
    await root.locator('.grid .card').first().waitFor();
    await page.waitForFunction(({ theme, preset }) => {
      const sr = document.querySelector('#margin-root')?.shadowRoot;
      const app = sr?.querySelector('.app');
      const et = sr?.querySelector('.top .et');
      return app?.dataset.theme === theme
        && app?.dataset.glass === 'liquid'
        && app?.dataset.glassPreset === preset
        && !!et && /url\(["']?#lg-/.test(et.style.backdropFilter);
    }, { theme, preset });
    await paintBackdrop('#margin-root', theme);
    await page.waitForTimeout(180);

    // Confirm outer Kora prism scales on .et remain completely untouched (3 RGB passes, R > G > B)
    const outerScales = await root.evaluate((host) => {
      const sr = host.shadowRoot;
      const et = sr.querySelector('.top .et');
      const id = et.style.backdropFilter.match(/#([\w-]+)/)?.[1];
      return [...(sr.getElementById(id)?.querySelectorAll('feDisplacementMap') ?? [])].map((n) => Number(n.getAttribute('scale')));
    });
    assert.equal(outerScales.length, 3, `${theme}/${preset}: outer .et lost 3-channel RGB dispersion`);
    assert.ok(outerScales[0] > outerScales[1] && outerScales[1] > outerScales[2], `${theme}/${preset}: outer .et R>G>B scales broken: ${JSON.stringify(outerScales)}`);

    // 1) Topbar icon capsule (.et): glide across icons & red unread badges
    const et = root.locator('.top .et');
    const btn0 = et.locator('.et-btn').first();
    const btn5 = et.locator('.et-btn').nth(5);
    await btn0.hover();
    await page.waitForTimeout(80);
    await btn5.hover();
    await page.waitForFunction(() => document.querySelector('#margin-root')?.shadowRoot?.querySelector('.top .et')?.hasAttribute('data-lens-active'), null, { timeout: 1500 });
    await page.waitForTimeout(65);
    const etMid = await hasVisibleCanvasPixels('.top .et .travel-lens-canvas', '.top .et .et-thumb');
    assert.ok(etMid.visible && etMid.nonZero > 40, `${theme}/${preset} .et mid-flight canvas missing pixels: ${JSON.stringify(etMid)}`);
    assert.ok(etMid.extendsTop >= 12 && etMid.extendsBottom >= 40, `${theme}/${preset} .et canvas overhang too small: ${JSON.stringify(etMid)}`);
    assert.equal(etMid.staticVis, 'hidden', `${theme}/${preset} .et static thumb must hide while lens is active (no ghosting): ${JSON.stringify(etMid)}`);

    const etBox = await et.boundingBox();
    await page.screenshot({
      path: join(out, `et-mid-${theme}-${preset}.png`),
      clip: {
        x: Math.max(0, etBox.x - 16),
        y: Math.max(0, etBox.y - 16),
        width: etBox.width + 32,
        height: etBox.height + 44,
      },
    });

    // Wait for settle and verify handoff back to static .et-thumb + 0 rAF
    await page.waitForFunction(() => !document.querySelector('#margin-root')?.shadowRoot?.querySelector('.top .et')?.hasAttribute('data-lens-active'), null, { timeout: 2500 });
    const etSettled = await et.evaluate((el) => {
      const canvas = el.querySelector('.travel-lens-canvas');
      const thumb = el.querySelector('.et-thumb');
      const masked = [...el.querySelectorAll('.et-btn')].filter((b) => b.style.maskImage).length;
      return {
        canvasDisplay: getComputedStyle(canvas).display,
        thumbVisibility: getComputedStyle(thumb).visibility,
        thumbOpacity: Number(getComputedStyle(thumb).opacity),
        masked,
      };
    });
    assert.equal(etSettled.canvasDisplay, 'none');
    assert.equal(etSettled.thumbVisibility, 'visible');
    assert.ok(etSettled.thumbOpacity > 0.98);
    assert.equal(etSettled.masked, 0, 'all per-item masks must clear on settle');
    await page.mouse.move(10, 420);
    await page.waitForTimeout(260);
    await assertIdleZeroRaf(`.et ${theme}/${preset}`);

    // 2) Home sticky category bar (.bar.stuck .tabs): ensure realistic multi-row feed height & scroll into stuck state
    await root.evaluate((host) => {
      const app = host.shadowRoot.querySelector('.app');
      const main = host.shadowRoot.querySelector('.main');
      if (main) main.style.minHeight = '2800px';
      app.scrollTop = 640;
      app.dispatchEvent(new Event('scroll'));
    });
    await root.locator('.bar.stuck .tabs').waitFor();
    await page.waitForTimeout(300);

    const tabs = root.locator('.bar.stuck .tabs');
    const tabBtns = tabs.locator(':scope > .tab');
    const tabCount = await tabBtns.count();
    assert.ok(tabCount >= 3, `expected at least 3 home tabs, got ${tabCount}`);

    // 2a) Click switch: tab 0 (推荐) -> last tab (老片回顾)
    await tabBtns.last().click();
    await page.waitForFunction(() => document.querySelector('#margin-root')?.shadowRoot?.querySelector('.bar.stuck .tabs')?.hasAttribute('data-lens-active'), null, { timeout: 1500 });
    await page.waitForTimeout(65);
    const tabsMid = await hasVisibleCanvasPixels('.bar.stuck .tabs .travel-lens-canvas', '.bar.stuck .tabs .tabs-ind');
    assert.ok(tabsMid.visible && tabsMid.nonZero > 40, `${theme}/${preset} sticky tabs mid-flight missing pixels: ${JSON.stringify(tabsMid)}`);
    assert.ok(tabsMid.extendsTop >= 12 && tabsMid.extendsBottom >= 36, `${theme}/${preset} sticky tabs overhang too small: ${JSON.stringify(tabsMid)}`);
    assert.equal(tabsMid.staticVis, 'hidden', `${theme}/${preset} static .tabs-ind must hide while lens is active: ${JSON.stringify(tabsMid)}`);

    const tabsBox = await tabs.boundingBox();
    await page.screenshot({
      path: join(out, `tabs-click-mid-${theme}-${preset}.png`),
      clip: {
        x: Math.max(0, tabsBox.x - 20),
        y: Math.max(0, tabsBox.y - 18),
        width: tabsBox.width + 40,
        height: tabsBox.height + 46,
      },
    });
    await page.waitForFunction(() => !document.querySelector('#margin-root')?.shadowRoot?.querySelector('.bar.stuck .tabs')?.hasAttribute('data-lens-active'), null, { timeout: 2500 });
    await assertIdleZeroRaf(`sticky tabs click ${theme}/${preset}`);

    // 2b) Press-and-drag switch: hold >= 100ms on last tab, drag smoothly over middle tab (tab 1) and release
    const lastBox = await tabBtns.last().boundingBox();
    const midBox = await tabBtns.nth(1).boundingBox();
    await page.mouse.move(lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(140);
    assert.equal(await tabs.evaluate((el) => el.hasAttribute('data-lens-active')), true, `${theme}/${preset}: holding >= 100ms must swell convex lens`);
    await page.mouse.move(midBox.x + midBox.width / 2, midBox.y + midBox.height / 2, { steps: 10 });
    await page.waitForTimeout(80);

    const dragShotBox = await tabs.boundingBox();
    await page.screenshot({
      path: join(out, `tabs-drag-${theme}-${preset}.png`),
      clip: {
        x: Math.max(0, dragShotBox.x - 20),
        y: Math.max(0, dragShotBox.y - 18),
        width: dragShotBox.width + 40,
        height: dragShotBox.height + 46,
      },
    });

    await page.mouse.up();
    await page.waitForFunction(() => {
      const sr = document.querySelector('#margin-root')?.shadowRoot;
      const t = sr?.querySelectorAll('.bar.stuck .tabs > .tab')[1];
      const host = sr?.querySelector('.bar.stuck .tabs');
      return t?.getAttribute('aria-selected') === 'true' && !host?.hasAttribute('data-lens-active');
    }, null, { timeout: 2500 });
    await assertIdleZeroRaf(`sticky tabs drag ${theme}/${preset}`);

    // Follow the visible glass itself. A canvas with nontransparent pixels can
    // pass the checks above even if it first appears at the destination.
    for (const [index, input] of [[tabCount - 1, 'hold'], [0, 'click'], [2, 'keyboard']]) {
      const target = tabBtns.nth(index);
      if (input === 'keyboard') await target.focus();
      const trace = await tabs.evaluateHandle((host, index) => {
        const canvas = host.querySelector('.travel-lens-canvas');
        const ctx = canvas.getContext('2d');
        const buttonCenter = button => button.offsetLeft + button.offsetWidth / 2;
        const start = buttonCenter(host.querySelector('[aria-selected="true"]'));
        const end = buttonCenter(host.querySelectorAll(':scope > .tab')[index]);
        const positions = [];
        let frame;
        const sample = () => {
          if (host.hasAttribute('data-lens-active') && canvas.offsetHeight) {
            const y = Math.floor((host.clientHeight / 2 - canvas.offsetTop) * canvas.height / canvas.offsetHeight);
            const pixels = ctx.getImageData(0, y, canvas.width, 1).data;
            let left = canvas.width, right = -1;
            for (let x = 0; x < canvas.width; x++) {
              if (pixels[x * 4 + 3] > 35) { left = Math.min(left, x); right = x; }
            }
            if (right >= left) {
              const center = canvas.offsetLeft + (left + right) / 2 * canvas.offsetWidth / canvas.width;
              positions.push((center - start) / (end - start));
            }
          }
          frame = requestAnimationFrame(sample);
        };
        frame = requestAnimationFrame(sample);
        return () => { cancelAnimationFrame(frame); return positions; };
      }, index);
      if (input === 'hold') {
        const box = await target.boundingBox();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.waitForTimeout(165);
        await page.mouse.up();
      } else if (input === 'keyboard') {
        await page.keyboard.press('Enter');
      } else {
        await target.click();
      }
      await page.waitForFunction(index => {
        const host = document.querySelector('#margin-root').shadowRoot.querySelector('.bar.stuck .tabs');
        return host?.querySelectorAll(':scope > .tab')[index]?.getAttribute('aria-selected') === 'true'
          && !host.hasAttribute('data-lens-active');
      }, index);
      const positions = await trace.evaluate(stop => stop());
      await trace.dispose();
      assert.ok(positions.some(p => p < .3) && positions.some(p => p > .3 && p < .85) && positions.some(p => p > .85),
        `${theme}/${preset} ${input}: missing visible travel from previous tab: ${positions.map(p => p.toFixed(2))}`);
    }
    results.push({ theme, preset, outerScales, etMid, tabsMid, ok: true });
    console.log(`PASS ${theme}/${preset}: .et + .bar.stuck .tabs click/drag travel lens, outer Kora intact, 0 rAF idle`);
  }

  // Keep the actual extension code running in its isolated world: count bitmap changes
  // with a captured canvas stream (Chromium submits a frame on each canvas repaint).
  const sticky = page.locator('#margin-root .bar.stuck .tabs');
  for (const zoom of [0.8, 1.25]) {
    await page.locator('#margin-root .main').evaluate((main, scale) => {
      main.style.setProperty('--margin-zoom', String(scale));
      main.closest('.app').scrollTop = 850;
    }, zoom);
    await sticky.waitFor();
    await page.waitForTimeout(350);
    const tab = sticky.locator(':scope > .tab').last();
    const previous = sticky.locator(':scope > .tab').first();
    const start = await previous.boundingBox();
    const target = await tab.boundingBox();
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(180);
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2);
    await page.waitForTimeout(900);
    assert.ok(await tab.evaluate(el => el.style.maskImage.includes('transparent')),
      `zoom ${zoom}: stationary lens must cover the tab under the pointer`);
    const extraFrames = await sticky.evaluate(async el => {
      const stream = el.querySelector('canvas').captureStream();
      const track = stream.getVideoTracks()[0];
      const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
      let frames = 0;
      const count = async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          frames++;
          value.close();
        }
      };
      const running = count();
      await new Promise(resolve => setTimeout(resolve, 300));
      await reader.cancel();
      track.stop();
      await running;
      return frames;
    });
    console.log(`Held lens at ${zoom * 100}%: ${extraFrames} captured frames in 300 ms`);
    assert.ok(extraFrames <= 1, `zoom ${zoom}: held lens repainted ${extraFrames} times`);
    await page.mouse.up();
    await page.waitForFunction(() => !document.querySelector('#margin-root').shadowRoot.querySelector('.bar .tabs').hasAttribute('data-lens-active'));
    assert.equal(await tab.getAttribute('aria-selected'), 'true');
  }
  await page.locator('#margin-root .main').evaluate(main => {
    main.style.removeProperty('--margin-zoom');
    main.closest('.app').scrollTop = 850;
  });
  await sticky.waitFor();
  console.log('PASS content zoom 80%/125%: drag target, mask, release and stationary GPU drawing');

  for (const headerStatic of [false, true]) {
    await set({ headerStatic });
    const app = page.locator('#margin-root .app');
    await page.waitForFunction(value => document.querySelector('#margin-root').shadowRoot.querySelector('.app').classList.contains('header-static') === value, headerStatic);
    const states = await app.evaluate(async el => {
      const bar = el.querySelector('.bar'), mark = el.querySelector('.bar-mark');
      const frame = () => new Promise(r => requestAnimationFrame(r));
      el.scrollTop = 0;
      await frame(); await frame();
      const line = el.getBoundingClientRect().top + (el.classList.contains('header-static') ? 0 : 72);
      const leave = Math.floor(mark.getBoundingClientRect().top - line);
      const enter = Math.ceil(mark.getBoundingClientRect().bottom - line);
      const seen = [];
      const move = async y => {
        el.scrollTop = y;
        await frame(); await frame();
        seen.push(bar.classList.contains('stuck'));
      };
      await move(leave - 8);
      await move(enter + 2);
      for (let i = 0; i < 6; i++) await move(i % 2 ? leave + 1 : enter - 1);
      await move(leave - 2);
      await move(enter + 480);
      const top = bar.getBoundingClientRect().top;
      for (let y = 1; y <= 12; y++) await move(enter + 480 + y);
      return { seen, drift: Math.abs(bar.getBoundingClientRect().top - top) };
    });
    assert.deepEqual(states.seen, [false, ...Array(7).fill(true), false, ...Array(13).fill(true)], `sticky boundary, headerStatic=${headerStatic}`);
    assert.ok(states.drift < 1, `sticky bar moved ${states.drift}px after settling`);
  }
  await set({ headerStatic: false });
  console.log('PASS slow scroll, reversals at the sticky boundary and scrollbar jumps with both header modes');

  // 3) Verify topbar drawer click & external link href stay intact (no drag hijack)
  const root = page.locator('#margin-root');
  const liveHref = await root.locator('.top .et a[aria-label="直播"]').getAttribute('href');
  assert.match(liveHref || '', /live\.bilibili\.com/);
  await root.locator('.top .et button[aria-label="收藏"]').click();
  await root.locator('.fav-layer[data-open="true"], .sheet-layer[data-open="true"]').first().waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  console.log('PASS .et links and drawer buttons stay fully interactive');

  const categories = root.locator('.bar.stuck .tabs');
  await set({ glass: 'soft' });
  await page.waitForFunction(() => document.documentElement.dataset.marginGlass === 'soft');
  await categories.locator(':scope > .tab').nth(1).click();
  await page.waitForFunction(() => document.querySelector('#margin-root').shadowRoot.querySelector('.bar.stuck .tabs')?.hasAttribute('data-lens-active'));
  await page.waitForFunction(() => !document.querySelector('#margin-root').shadowRoot.querySelector('.bar.stuck .tabs')?.hasAttribute('data-lens-active'));
  // 4) Degradation checks: flat mode, margin-ui-still, reduced-motion, reduced-transparency
  for (const [label, setup] of [
    ['flat', async () => { await set({ glass: 'flat' }); await page.waitForFunction(() => document.documentElement.dataset.marginGlass === 'flat'); }],
    ['ui-still', async () => { await set({ glass: 'liquid', uiEffects: false }); await page.waitForFunction(() => document.documentElement.classList.contains('margin-ui-still')); }],
    ['reduced-motion', async () => { await set({ glass: 'liquid', uiEffects: true, reduceMotion: true }); await page.waitForFunction(() => document.documentElement.classList.contains('margin-reduce')); }],
  ]) {
    await setup();
    const tabs = root.locator('.bar.stuck .tabs');
    if (label === 'flat') {
      const centers = await tabs.evaluate(async host => {
        const pill = host.querySelector('.tabs-ind'), target = host.querySelector('.tab');
        const x = () => pill.getBoundingClientRect().left;
        const start = x(), end = target.getBoundingClientRect().left, samples = [];
        target.click();
        const until = performance.now() + 500;
        do {
          await new Promise(requestAnimationFrame);
          samples.push((x() - start) / (end - start));
        } while (performance.now() < until);
        return samples;
      });
      assert.ok(centers.some(p => p > .05 && p < .95) && Math.abs(1 - centers.at(-1)) < .02,
        `flat material: the CSS pill must slide even without a WebGL lens, got ${centers}`);
    }
    await tabs.locator(':scope > .tab').first().click();
    await page.waitForTimeout(60);
    assert.equal(await tabs.evaluate((el) => el.hasAttribute('data-lens-active')), false, `${label}: sticky tabs must not activate travel lens`);
    const et = root.locator('.top .et');
    await et.locator('.et-btn').first().hover();
    await page.waitForTimeout(40);
    await et.locator('.et-btn').nth(4).hover();
    await page.waitForTimeout(60);
    assert.equal(await et.evaluate((el) => el.hasAttribute('data-lens-active')), false, `${label}: .et must not activate travel lens`);
    console.log(`PASS degradation: ${label}`);
  }

  // Reduced transparency degradation via CDP
  await set({ glass: 'liquid', uiEffects: true, reduceMotion: false });
  await page.waitForFunction(() => !document.documentElement.classList.contains('margin-reduce'));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  await page.waitForTimeout(100);
  const et = root.locator('.top .et');
  await et.locator('.et-btn').first().hover();
  await page.waitForTimeout(40);
  await et.locator('.et-btn').nth(3).hover();
  await page.waitForTimeout(60);
  assert.equal(await et.evaluate((el) => el.hasAttribute('data-lens-active')), false, 'reduced-transparency must not activate travel lens');
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-contrast', value: 'more' }] });
  await et.locator('.et-btn').first().hover();
  await et.locator('.et-btn').nth(3).hover();
  assert.equal(await et.evaluate(el => el.hasAttribute('data-lens-active') || [...el.querySelectorAll('.et-btn')].some(b => b.style.maskImage)), false,
    'native icons must remain visible when the system hides the lens in high contrast mode');
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
  await cdp.detach();
  console.log('PASS degradation: prefers-reduced-transparency');

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('ALL TRAVEL LENS CHECKS PASSED');
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  await ctx.close();
}
