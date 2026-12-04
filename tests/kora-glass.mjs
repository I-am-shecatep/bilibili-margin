import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

const ext = resolve(process.env.SMOKE_EXT || 'dist');
const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/kora-glass');
mkdirSync(out, { recursive: true });

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-kora-glass-')), {
  channel: 'chromium',
  headless: true,
  viewport: { width: 1440, height: 960 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

const errors = [];
try {
  await installMocks(ctx);
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const page = ctx.pages()[0];
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.message));

  const setGlass = (patch) => sw.evaluate(async (p) => {
    const k = 'margin:settings';
    const cur = (await chrome.storage.local.get(k))[k] || {};
    await chrome.storage.local.set({ [k]: { intro: false, weather: false, footprint: false, bg: { mode: 'fixed', shader: 'aurora', intensity: 0.85 }, ...cur, ...p } });
  }, patch);

  const readSettings = () => sw.evaluate(async () => (await chrome.storage.local.get('margin:settings'))['margin:settings']);

  // 0) Verify Settings -> 外观 merges glass + presets into ONE 4-option row and removes 液态光学预设
  await setGlass({ theme: 'dark', glass: 'soft', glassPreset: 'clear' });
  await page.goto('https://www.bilibili.com/');
  const root = page.locator('#margin-root');
  await root.locator('.top [aria-label="设置"]').click();
  const dialog = page.getByRole('dialog', { name: '设置', exact: true });
  await dialog.getByRole('tab', { name: '外观', exact: true }).click();
  await page.waitForTimeout(250);
  const glassRow = dialog.locator('.row').filter({ has: page.locator('.row-label > span', { hasText: '界面质感' }) });
  await glassRow.waitFor();
  const glassOpts = await glassRow.getByRole('radio').allTextContents();
  assert.deepEqual(glassOpts, ['柔和磨砂', 'Apple 极清', '强折射棱镜', '简洁平面']);
  assert.equal(await dialog.locator('.row-label > span', { hasText: '液态光学预设' }).count(), 0, 'separate 液态光学预设 row should be removed');
  assert.equal(await glassRow.getByRole('radio', { name: '柔和磨砂', exact: true }).getAttribute('aria-checked'), 'true');
  assert.equal(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth), true, 'settings dialog overflowed at 1440px');
  // Performance regression guard: giant 960x680 settings sheet must NOT run heavy backdrop-filter blur over video/shader
  assert.equal(await dialog.evaluate((el) => getComputedStyle(el).backdropFilter), 'none', 'settings dialog should avoid heavy full-dialog backdrop-filter');
  await page.screenshot({ path: join(out, 'settings-appearance-4modes-dark.png') });

  // Click through all 4 options via UI and verify exact persisted storage & live attributes
  await glassRow.getByRole('radio', { name: 'Apple 极清', exact: true }).click();
  await page.waitForFunction(() => {
    const app = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.app');
    return app?.dataset.glass === 'liquid' && app?.dataset.glassPreset === 'clear';
  });
  assert.equal((await readSettings()).glass, 'liquid');
  assert.equal((await readSettings()).glassPreset, 'clear');

  await glassRow.getByRole('radio', { name: '强折射棱镜', exact: true }).click();
  await page.waitForFunction(() => {
    const app = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.app');
    return app?.dataset.glass === 'liquid' && app?.dataset.glassPreset === 'prism';
  });
  assert.equal((await readSettings()).glass, 'liquid');
  assert.equal((await readSettings()).glassPreset, 'prism');

  await glassRow.getByRole('radio', { name: '简洁平面', exact: true }).click();
  await page.waitForFunction(() => {
    const app = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.app');
    return app?.dataset.glass === 'flat';
  });
  assert.equal((await readSettings()).glass, 'flat');

  await glassRow.getByRole('radio', { name: '柔和磨砂', exact: true }).click();
  await page.waitForFunction(() => {
    const app = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.app');
    return app?.dataset.glass === 'soft';
  });
  assert.equal((await readSettings()).glass, 'soft');
  assert.equal(await glassRow.getAttribute('data-modified'), null, 'returning to default 柔和磨砂 must clear data-modified');

  // Check 375px narrow viewport zero horizontal overflow on settings appearance tab
  await page.setViewportSize({ width: 375, height: 812 });
  await page.waitForTimeout(150);
  const narrow = await dialog.evaluate((el) => {
    const main = el.querySelector('.stg-main');
    const dr = el.getBoundingClientRect();
    const radios = [...el.querySelectorAll('.row')].find((r) => r.querySelector('.row-label > span')?.textContent === '界面质感')?.querySelectorAll('[role="radio"]') ?? [];
    const maxRadioRight = Math.max(...[...radios].map((r) => r.getBoundingClientRect().right));
    return { dialogOverflow: el.scrollWidth > el.clientWidth, mainOverflow: main.scrollWidth > main.clientWidth, maxRadioRight, dialogRight: dr.right };
  });
  assert.equal(narrow.dialogOverflow, false, `settings dialog overflowed at 375px: ${JSON.stringify(narrow)}`);
  assert.equal(narrow.mainOverflow, false, `settings main overflowed at 375px: ${JSON.stringify(narrow)}`);
  assert.ok(narrow.maxRadioRight <= narrow.dialogRight + 1, `glass radio clipped at 375px: ${JSON.stringify(narrow)}`);
  await page.screenshot({ path: join(out, 'settings-appearance-375.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  await dialog.locator('.sheet-x').click();
  await page.waitForTimeout(220);
  console.log('PASS Settings -> 外观 unified 4-mode row (柔和磨砂 | Apple 极清 | 强折射棱镜 | 简洁平面), storage sync, reset, and 375px layout');

  // 1) Verify Apple 极清 (liquid + clear) optics & compositor performance guards
  await setGlass({ theme: 'dark', glass: 'liquid', glassPreset: 'clear' });
  await root.locator('.top .et[data-material="lens"]').waitFor();
  await page.waitForFunction(() => {
    const sr = document.querySelector('#margin-root')?.shadowRoot;
    const et = sr?.querySelector('.top .et');
    return !!et && /url\(["']?#lg-/.test(et.style.backdropFilter);
  });

  const clearCheck = await root.evaluate((host) => {
    const sr = host.shadowRoot;
    const et = sr.querySelector('.top .et');
    const fid = et.style.backdropFilter.match(/#([\w-]+)/)?.[1];
    const filter = fid ? sr.getElementById(fid) : null;
    const scales = [...(filter?.querySelectorAll('feDisplacementMap') ?? [])].map((n) => Number(n.getAttribute('scale')));
    const dyn = sr.getElementById('lg-dynamic');
    const etStyle = getComputedStyle(et);
    const upload = sr.querySelector('.top .upload');
    const uploadOutline = upload ? getComputedStyle(upload).outlineStyle : 'none';
    const dur = sr.querySelector('.grid .card .dur');
    const hsBtn = sr.querySelector('.hs-btn');
    const beforeMask = getComputedStyle(et, '::before').maskComposite;
    return {
      backdrop: et.style.backdropFilter,
      scales,
      outlineStyle: etStyle.outlineStyle,
      uploadOutline,
      boxShadow: etStyle.boxShadow,
      beforeMask,
      durBackdrop: dur ? getComputedStyle(dur).backdropFilter : 'none',
      hsBtnBackdrop: hsBtn ? getComputedStyle(hsBtn).backdropFilter : 'none',
      dynHasTurbulence: !!dyn?.querySelector('feTurbulence'),
      dynHasFeImage: !!dyn?.querySelector('feImage'),
    };
  });
  assert.match(clearCheck.backdrop, /blur\(0\.35px\)/);
  assert.match(clearCheck.backdrop, /saturate\(124%\)/);
  assert.equal(clearCheck.scales.length, 3);
  assert.ok(clearCheck.scales[0] > clearCheck.scales[1] && clearCheck.scales[1] > clearCheck.scales[2], `expected R>G>B scales, got ${JSON.stringify(clearCheck.scales)}`);
  assert.equal(clearCheck.outlineStyle, 'none', 'liquid mode must have zero 360° outline');
  assert.equal(clearCheck.uploadOutline, 'none', 'liquid mode upload pill must have zero 360° outline');
  assert.match(clearCheck.boxShadow, /inset/, 'expected hardware inset diagonal specular bevel');
  assert.equal(clearCheck.durBackdrop, 'none', 'card .dur badges must NEVER use backdrop-filter (GPU compositor killer)');
  assert.equal(clearCheck.hsBtnBackdrop, 'none', '.hs-btn must NEVER nest backdrop-filter inside .hero-search');
  assert.equal(clearCheck.dynHasTurbulence, false, '#lg-dynamic must not use feTurbulence noise');
  assert.equal(clearCheck.dynHasFeImage, true, '#lg-dynamic must use baked Snell SDF feImage');
  await page.screenshot({ path: join(out, 'home-liquid-clear-dark.png'), clip: { x: 0, y: 0, width: 1440, height: 460 } });
  console.log('PASS Apple 极清: Snell SDF + RGB dispersion + hardware diagonal rim + zero outline + zero card/nested blur');

  // 2) Switch to 强折射棱镜 (prism) and 柔和磨砂 (soft frosted base) in dark/light themes
  await setGlass({ glass: 'liquid', glassPreset: 'prism', theme: 'dark' });
  await page.waitForFunction(() => {
    const et = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.top .et');
    return !!et && /blur\(0\.15px\)/.test(et.style.backdropFilter);
  });
  const prismScales = await root.evaluate((host) => {
    const sr = host.shadowRoot;
    const et = sr.querySelector('.top .et');
    const fid = et.style.backdropFilter.match(/#([\w-]+)/)?.[1];
    return [...sr.getElementById(fid).querySelectorAll('feDisplacementMap')].map((n) => Number(n.getAttribute('scale')));
  });
  assert.ok(prismScales[0] > clearCheck.scales[0], `prism R scale (${prismScales[0]}) should exceed clear (${clearCheck.scales[0]})`);
  await page.screenshot({ path: join(out, 'home-liquid-prism-dark.png'), clip: { x: 0, y: 0, width: 1440, height: 220 } });

  await setGlass({ glass: 'soft', glassPreset: 'clear', theme: 'dark' });
  await page.waitForFunction(() => {
    const et = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.top .et');
    return !!et && !et.style.backdropFilter.includes('url(') && /blur\(10px\)/.test(et.style.backdropFilter);
  });
  await page.screenshot({ path: join(out, 'home-soft-dark.png'), clip: { x: 0, y: 0, width: 1440, height: 220 } });

  await setGlass({ glass: 'soft', glassPreset: 'clear', theme: 'light' });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(out, 'home-soft-light.png'), clip: { x: 0, y: 0, width: 1440, height: 220 } });

  await setGlass({ glass: 'liquid', glassPreset: 'clear', theme: 'light' });
  await page.waitForFunction(() => {
    const et = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.top .et');
    return !!et && /blur\(0\.35px\)/.test(et.style.backdropFilter);
  });
  await page.screenshot({ path: join(out, 'home-liquid-clear-light.png'), clip: { x: 0, y: 0, width: 1440, height: 460 } });
  console.log('PASS 强折射棱镜 & 柔和磨砂 (10px GPU frosted base) live updates in light/dark themes');

  // 3) Verify compositor pointer glow (.lg-glow opacity 1 -> 0, translate3d) and spring droplet slider
  const etBox = await root.locator('.top .et').boundingBox();
  await page.mouse.move(etBox.x + 24, etBox.y + etBox.height / 2);
  await page.waitForTimeout(80);
  const glowOn = await root.locator('.top .et').evaluate((el) => {
    const g = el.querySelector('.lg-glow');
    return { opacity: g?.style.opacity, transform: g?.style.transform };
  });
  assert.equal(glowOn.opacity, '1');
  assert.match(glowOn.transform || '', /^translate3d\(/);
  const btn0 = root.locator('.top .et .et-btn').first();
  const btnLast = root.locator('.top .et .et-btn').nth(4);
  await btn0.hover();
  await page.waitForTimeout(80);
  await btnLast.hover();
  await page.waitForTimeout(260);
  const settledDiff = await root.locator('.top .et').evaluate((el) => {
    const b = el.querySelectorAll('.et-btn')[4].getBoundingClientRect();
    const t = el.querySelector('.et-thumb').getBoundingClientRect();
    return Math.abs(b.left - t.left);
  });
  assert.ok(settledDiff < 1, `spring droplet did not settle cleanly: diff=${settledDiff}`);
  await page.mouse.move(10, 400);
  await page.waitForTimeout(80);
  assert.equal(await root.locator('.top .et .lg-glow').evaluate((el) => el.style.opacity), '0');
  console.log('PASS compositor pointer light pool (.lg-glow translate3d), idle clear (opacity=0), and spring droplet slider settle < 1px');

  // 4) Verify / Command Palette (.cp-panel) across all 4 modes on Space takeover page (shell.ts)
  const readAlpha = (rgba) => {
    const m = rgba.match(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?\)/);
    return m ? (m[1] === undefined ? 1 : Number(m[1])) : 1;
  };
  await setGlass({ theme: 'dark', glass: 'liquid', glassPreset: 'clear', bg: { mode: 'fixed', shader: 'aurora', intensity: 0.9 } });
  await page.goto('https://space.bilibili.com/2/video', { waitUntil: 'domcontentloaded' });
  await root.locator('.top .search').waitFor();

  await root.locator('.top .search').click();
  await page.waitForFunction(() => {
    const sr = document.querySelector('#margin-root')?.shadowRoot;
    const cp = sr?.querySelector('.cp');
    const panel = sr?.querySelector('.cp-panel');
    return cp?.dataset.open === 'true' && !cp.classList.contains('cp-clipping') && panel?.hasAttribute('data-kora-ptr');
  });

  const inspectCp = () => root.evaluate((host) => {
    const sr = host.shadowRoot;
    const panel = sr.querySelector('.cp-panel');
    const et = sr.querySelector('.top .et');
    const s = getComputedStyle(panel);
    const glow = panel.querySelector('.lg-glow');
    return {
      bg: s.backgroundColor,
      backdrop: s.backdropFilter,
      inlineBackdrop: panel.style.backdropFilter,
      outlineStyle: s.outlineStyle,
      boxShadow: s.boxShadow,
      etBackdrop: getComputedStyle(et).backdropFilter,
      hasPtr: panel.hasAttribute('data-kora-ptr'),
      glowOpacity: glow?.style.opacity ?? '',
    };
  });

  const cpClearDark = await inspectCp();
  assert.ok(readAlpha(cpClearDark.bg) > 0 && readAlpha(cpClearDark.bg) < 0.8, `Apple 极清 dark cp must be translucent, got ${cpClearDark.bg}`);
  assert.match(cpClearDark.backdrop, /blur\(10px\)/);
  assert.equal(cpClearDark.inlineBackdrop.includes('url('), false, 'large .cp-panel must use fast hardware CSS blur, not 1.5M-pixel SVG displacement');
  assert.equal(cpClearDark.outlineStyle, 'none');
  const cpBox = await root.locator('.cp-panel').boundingBox();
  await page.mouse.move(cpBox.x + 120, cpBox.y + 120);
  await page.waitForTimeout(60);
  assert.equal((await inspectCp()).glowOpacity, '1');
  await page.screenshot({ path: join(out, 'cp-liquid-clear-dark.png') });

  // 强折射棱镜 (liquid + prism)
  await setGlass({ glass: 'liquid', glassPreset: 'prism', theme: 'dark' });
  await page.waitForFunction(() => getComputedStyle(document.querySelector('#margin-root')?.shadowRoot?.querySelector('.cp-panel')).backdropFilter.includes('blur(7px)'));
  const cpPrismDark = await inspectCp();
  assert.ok(readAlpha(cpPrismDark.bg) < readAlpha(cpClearDark.bg), `prism panel should be clearer than clear (${cpPrismDark.bg} vs ${cpClearDark.bg})`);
  await page.screenshot({ path: join(out, 'cp-liquid-prism-dark.png') });

  // 柔和磨砂 (soft): adopts 轻磨砂水滴 frosted base (12px panel blur, rgba(22,22,25,0.62) dark, zero SVG url(#lg-))
  await setGlass({ glass: 'soft', glassPreset: 'clear', theme: 'dark' });
  await page.waitForFunction(() => {
    const panel = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.cp-panel');
    return !!panel && getComputedStyle(panel).backdropFilter.includes('blur(12px)');
  });
  const cpSoftDark = await inspectCp();
  assert.equal(cpSoftDark.bg, 'rgba(22, 22, 25, 0.62)', `expected frosted dark base, got ${cpSoftDark.bg}`);
  assert.equal(cpSoftDark.outlineStyle, 'none');
  await page.screenshot({ path: join(out, 'cp-soft-dark.png') });

  // 简洁平面 (flat): PURE flat — zero liquid glass, zero blur, zero pointer glow!
  await setGlass({ glass: 'flat', glassPreset: 'clear', theme: 'dark' });
  await page.waitForFunction(() => {
    const panel = document.querySelector('#margin-root')?.shadowRoot?.querySelector('.cp-panel');
    return !!panel && getComputedStyle(panel).backdropFilter === 'none';
  });
  await page.mouse.move(cpBox.x + 180, cpBox.y + 180);
  await page.waitForTimeout(60);
  const cpFlatDark = await inspectCp();
  assert.equal(cpFlatDark.backdrop, 'none');
  assert.equal(cpFlatDark.etBackdrop, 'none');
  assert.equal(readAlpha(cpFlatDark.bg), 1, `flat mode .cp-panel must be opaque solid surface, got ${cpFlatDark.bg}`);
  assert.equal(cpFlatDark.glowOpacity, '0', 'flat mode must disable pointer subsurface glow');
  await page.screenshot({ path: join(out, 'cp-flat-dark.png') });

  // Light theme captures for 柔和磨砂 & 简洁平面
  await setGlass({ glass: 'soft', glassPreset: 'clear', theme: 'light' });
  await page.waitForTimeout(500);
  const cpSoftLight = await inspectCp();
  assert.equal(cpSoftLight.bg, 'rgba(250, 249, 246, 0.72)', `expected frosted light base, got ${cpSoftLight.bg}`);
  await page.screenshot({ path: join(out, 'cp-soft-light.png') });

  await setGlass({ glass: 'flat', glassPreset: 'clear', theme: 'light' });
  await page.waitForTimeout(200);
  const cpFlatLight = await inspectCp();
  assert.equal(cpFlatLight.backdrop, 'none');
  assert.equal(readAlpha(cpFlatLight.bg), 1, `flat light cp must be solid surface, got ${cpFlatLight.bg}`);
  await page.screenshot({ path: join(out, 'cp-flat-light.png') });

  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#margin-root')?.shadowRoot?.querySelector('.cp')?.hidden === true);
  console.log('PASS / Command Palette across all 4 modes (柔和磨砂 / Apple 极清 / 强折射棱镜 / 简洁平面) in dark & light themes');

  // 5) Verify restored glass keeps hero-search hidden behind / & visible light settings search
  await setGlass({ theme: 'light', glass: 'liquid', glassPreset: 'clear', footprint: true });
  await page.goto('https://www.bilibili.com/', { waitUntil: 'domcontentloaded' });
  await root.locator('.hero-search').waitFor();
  await page.keyboard.press('/');
  await page.waitForFunction(() => document.querySelector('#margin-root')?.shadowRoot?.querySelector('.cp')?.dataset.open === 'true');
  const heroVis = await root.evaluate((host) => getComputedStyle(host.shadowRoot.querySelector('.hero-search')).visibility);
  assert.equal(heroVis, 'hidden', 'hero-search must hide while / command palette is open to prevent bleed-through');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.querySelector('#margin-root')?.shadowRoot?.querySelector('.cp')?.hidden === true);
  await root.locator('.top [aria-label="设置"]').click();
  await page.waitForTimeout(200);
  const stgLightSearch = await root.evaluate((host) => getComputedStyle(host.shadowRoot.querySelector('.sheet.stg .stg-search')).backgroundColor);
  assert.match(stgLightSearch, /rgba\(23,\s*24,\s*26/, `light settings search box should stay visible, got ${stgLightSearch}`);
  console.log('PASS crystal glass restored + hidden hero-search behind / + visible light settings search');

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('ALL KORA LIQUID GLASS CHECKS PASSED');
} finally {
  await ctx.close();
}
