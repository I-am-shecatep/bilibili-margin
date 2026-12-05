import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const ext = resolve(process.env.SMOKE_EXT || 'dist');
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-visualizer-')), {
  channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
  executablePath: process.env.CHROMIUM_PATH,
  headless: true,
  args: [`--load-extension=${ext}`, `--disable-extensions-except=${ext}`],
});
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const page = context.pages()[0];
  await page.goto(new URL('wallpaper.html', worker.url()).href);
  await page.evaluate(() => {
    // Provide a deterministic author preset. No clock, rotating bars or particles.
    const values = {
      imageoptions1: 2, backgroundsource: 1, backgroundcolor: '0 0 0', backgroundimagef: 'files/9P{9F%M@%.gif',
      audiocount: 128, normalize: false, noise: false, resposive: 100, reverseright: false,
      barcolor: '1 1 1', baropacity: 100, barcircledistance: 2, barheight: 50, barsarc: 360,
      barwidth: 2, barsrotate: 0, barcolortype: 1, circleradius: 8, circlerotate: 0,
      circlearc: 360, circlecolor: '1 1 1', circleopacity: 100, cbassmultiplier: 1,
      c1bassmultiplier: 1, bbassmultiplier: 1, bassshakemultiplier: 0, beattolerance: 0,
      eqpositionx: 0, eqpositiony: 0, userspectrumrotation: 0, userrainbowrotate: 0,
      particlestyle: 1, particlenum: 0, particlenumaudio: 0, secondcircle: false,
      showclock: false, showtext: false, frameratepersecond: false,
    };
    const properties = Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));
    const gif = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='), c => c.charCodeAt(0));
    const frame = document.createElement('iframe');
    frame.sandbox = 'allow-scripts';
    frame.style.cssText = 'position:fixed;top:0;left:0;z-index:99999';
    frame.width = '320';
    frame.height = '180';
    window.events = [];
    window.send = (margin, extra = {}) => frame.contentWindow.postMessage({ margin, run: 1, ...extra }, '*');
    window.addEventListener('message', e => {
      if (e.source !== frame.contentWindow) return;
      window.events.push(e.data);
      if (e.data?.margin !== 'wwgl-boot') return;
      window.send('wwgl-load', {
        fps: 30, paused: false, project: { general: { properties } },
        webPackage: { entry: 'index.html', files: {
          'files/9P{9F%M@%.gif': new Blob([gif]),
          'main.js': new Blob(['window.importedScriptExecuted = true;']),
        } },
      });
    });
    frame.src = chrome.runtime.getURL('wallpaper-visualizer.html');
    document.body.append(frame);
  });
  await page.waitForFunction(() => window.events.some(e => ['wwgl-ready', 'wwgl-error'].includes(e.margin)));
  assert.equal(await page.evaluate(() => window.events.at(-1).margin), 'wwgl-ready',
    JSON.stringify(await page.evaluate(() => window.events)));
  const frame = page.frames().find(f => f.url().endsWith('/wallpaper-visualizer.html'));
  const status = await frame.evaluate(() => ({
    origin: self.origin, privileged: Boolean(window.chrome?.runtime?.id),
    imported: Boolean(window.importedScriptExecuted),
    hasGif: document.querySelector('#overlay').style.backgroundImage.includes('data:image/gif;'),
  }));
  assert.deepEqual(status, { origin: 'null', privileged: false, imported: false, hasGif: true });
  const countWhitePixels = () => frame.evaluate(() => {
    const c = document.querySelector('canvas');
    const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 64) count++;
    return count;
  });
  const baseline = await countWhitePixels();
  await page.evaluate(() => {
    window.feed = setInterval(() => window.send('wwgl-audio', { bands: new Float32Array(128).fill(0.35) }), 40);
  });
  await frame.waitForFunction(() => window.audioSample.some(value => value > 0.01));
  const responding = await countWhitePixels();
  assert.ok(responding > baseline + 20, `Author canvas lit pixels silent=${baseline}, audio=${responding}`);
  await page.evaluate(() => { clearInterval(window.feed); window.send('wwgl-audio', { bands: null }); });
  await frame.waitForFunction(() => window.audioSample.every(value => value < 0.001));
  assert.equal(await countWhitePixels(), baseline);
  await page.evaluate(() => window.send('wwgl-ctrl', { paused: true, fps: 30 }));
  await frame.waitForFunction(() => document.querySelector('#overlay').style.backgroundImage.includes('data:image/png;'));
  const draws = await frame.evaluate(() => window.frameRate);
  await page.waitForTimeout(120);
  assert.equal(await frame.evaluate(() => window.frameRate), draws);
  await page.evaluate(() => window.send('wwgl-ctrl', { paused: false, fps: 30 }));
  await frame.waitForFunction(() => document.querySelector('#overlay').style.backgroundImage.includes('data:image/gif;'));
  console.log(`Author canvas lit pixels silent=${baseline}, audio=${responding}; pause, original GIF and sandbox isolation passed.`);
} finally {
  await context.close();
}
