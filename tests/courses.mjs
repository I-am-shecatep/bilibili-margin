import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { installMocks } from './mocks.mjs';

const home = 'https://www.bilibili.com/';
const courseList = 'https://mall.bilibili.com/lesson/list';
const coursePlayer = 'https://mall.bilibili.com/lesson/play?courseId=10&lessonId=20&itemId=30';
const ext = resolve(process.env.SMOKE_EXT || 'dist');
const screenshots = process.env.SMOKE_OUT;
if (screenshots) mkdirSync(screenshots, { recursive: true });

// The native course routes require a signed-in account and an owned course. Exercise the DOM contract offline.
const rows = ['第一课', '第二课', '准备中'].map((title, index) => `
  <div class="_sectionWrap_fixture_20${index < 2 ? ' _sectionWrapEnable_fixture_62' : ''}">
    <div class="_sectionNum_fixture_29">${index + 1}</div>
    <div class="_sectionContent_fixture_39">
      <div class="_sectionName_fixture_42${index === 0 ? ' _sectionPlayName_fixture_50' : ''}">${title}</div>
      <div class="_sectionTime_fixture_54">${index < 2 ? '05:00' : ''}</div>
    </div>
  </div>`).join('');

const nativeList = `<div class="_courseListWrap_fixture_1"><div class="_list_fixture_7">
  <div class="_title_fixture_10">我买到的课程</div>
  ${['课程示例 A', '课程示例 B', '课程示例 C'].map((title, index) => `
    <div class="_courseItem_fixture_17">
      <div class="ant-image"><img class="_img_fixture_26" src="https://i0.hdslb.com/bfs/course/sample${index}.jpg" alt=""></div>
      <div><div class="_courseTitle_fixture_32">${title}</div><div class="_hours_fixture_42">共 3 课时</div></div>
    </div>`).join('')}
  </div></div>`;

const nativePlay = `<div class="_wrap_fixture_1"><div class="_contentWrap_fixture_7">
  <div class="_courseTitle_fixture_14">课程示例 A</div><div class="_content_fixture_7">
    <div class="_videoWrap_fixture_1"><div class="xgplayer"><video controls></video></div></div>
    <div class="_chapterWrap_fixture_65"><div class="_singleChapter_fixture_69">
      <div class="_titleWrap_fixture_73"><div class="_title_fixture_73">课程目录</div><div class="_hours_fixture_85">共 3 课时</div></div>
      <div id="chapter-scroll">${rows}</div>
    </div></div>
  </div></div></div>`;

const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-courses-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true,
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  viewport: { width: 1440, height: 900 },
});

try {
  await installMocks(context);
  await context.route('https://mall.bilibili.com/lesson/**', route => {
    const playing = new URL(route.request().url()).pathname === '/lesson/play';
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html>
      <meta charset="utf-8"><style>body{margin:0}._layout_fixture_1{min-width:78rem}
        ._videoWrap_fixture_1{width:70%;height:0;padding-top:39.375%;position:relative}
        .xgplayer,video{position:absolute;inset:0;width:100%;height:100%}</style>
      <div id="root"><div class="_layout_fixture_1"><header class="_header_fixture_1">B 站课程中心</header><main class="_main_fixture_1">${playing ? nativePlay : nativeList}</main></div></div>
      <template id="lesson-template">${nativePlay}</template>
      <script>
        document.querySelector('main').addEventListener('click', event => {
          if (event.target.closest('._courseItem_fixture_17')) {
            history.pushState(null, '', '${coursePlayer}');
            event.currentTarget.replaceChildren(document.getElementById('lesson-template').content.cloneNode(true));
          }
          const row = event.target.closest('._sectionWrapEnable_fixture_62');
          if (row) {
            document.querySelector('._sectionPlayName_fixture_50').classList.remove('_sectionPlayName_fixture_50');
            row.querySelector('._sectionName_fixture_42').classList.add('_sectionPlayName_fixture_50');
          }
        });
      </script>` });
  });

  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({ 'margin:settings': { intro: false, theme: 'light', bg: { mode: 'off' } } }));
  const page = context.pages()[0];
  const lesson = await context.newPage();
  await lesson.goto(courseList);
  assert.equal(await lesson.locator('html').getAttribute('data-margin-course'), null);
  await lesson.getByText('B 站课程中心').waitFor();

  await page.goto(home);
  await page.locator('#margin-root .hd-settings').click();
  const shortcut = page.locator('#margin-root .et-btn[aria-label="课程"]');
  assert.equal(await shortcut.isVisible(), false);
  await page.getByRole('tab', { name: '搜索与顶栏', exact: true }).click();
  await page.getByRole('button', { name: /顶栏入口/ }).click();
  const toggle = page.getByRole('switch', { name: '顶栏显示课程', exact: true });
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await toggle.click();
  await shortcut.waitFor();
  assert.equal(await shortcut.getAttribute('href'), courseList);
  assert.equal(await shortcut.locator('svg').count(), 1);

  const card = lesson.getByRole('button', { name: /课程示例 A/ });
  await card.waitFor();
  const courseHeader = lesson.locator('#margin-watch-top .top');
  await courseHeader.waitFor();
  assert.equal(await lesson.getByText('B 站课程中心').isVisible(), false);
  assert.equal(await courseHeader.getByRole('link', { name: '课程', exact: true }).getAttribute('href'), courseList);
  const gridStyle = el => [getComputedStyle(el).display, getComputedStyle(el).gridTemplateColumns.split(' ').length, getComputedStyle(el).gap];
  assert.deepEqual(await lesson.locator('._list_fixture_7').evaluate(gridStyle), await page.locator('#margin-root .home-grid').evaluate(gridStyle));
  const coverStyle = el => [getComputedStyle(el).aspectRatio, getComputedStyle(el).borderRadius];
  assert.deepEqual(await card.locator('.ant-image').evaluate(coverStyle), await page.locator('#margin-root .card:not(.sk) .cover').first().evaluate(coverStyle));
  if (screenshots) {
    await card.hover();
    await lesson.screenshot({ path: join(screenshots, 'courses-list.png') });
  }
  await lesson.locator('#root').evaluate(el => { el.dataset.probe = 'same-document'; });
  await card.press('Enter');
  await lesson.waitForURL(coursePlayer);
  const player = lesson.locator('video');
  const directory = lesson.locator('#chapter-scroll');
  const first = lesson.getByRole('button', { name: /第一课/ });
  const second = lesson.getByRole('button', { name: /第二课/ });
  await first.waitFor();
  assert.equal(await lesson.locator('#root').getAttribute('data-probe'), 'same-document');
  assert.equal(await first.getAttribute('aria-current'), 'true');
  assert.equal(await lesson.getByRole('button', { name: /准备中/ }).count(), 0);
  await player.evaluate(el => { el.dataset.probe = 'same-player'; });
  await second.press('Space');
  await second.and(lesson.locator('[aria-current="true"]')).waitFor();
  assert.equal(await first.getAttribute('aria-current'), null);
  assert.equal(await lesson.locator('[data-margin-course-count]').getAttribute('data-margin-course-count'), '(2/3)');
  assert.equal(await first.evaluate(el => getComputedStyle(el).height), '36px');
  assert.equal(await player.getAttribute('data-probe'), 'same-player');

  const desktop = await player.boundingBox(), sidebar = await directory.boundingBox();
  assert(desktop.x + desktop.width <= sidebar.x);
  assert(Math.abs(desktop.width / desktop.height - 16 / 9) < 0.02);
  if (screenshots) await lesson.screenshot({ path: join(screenshots, 'courses-play.png') });
  await lesson.setViewportSize({ width: 390, height: 844 });
  assert((await directory.boundingBox()).y > (await player.boundingBox()).y);
  assert(await lesson.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (screenshots) await lesson.screenshot({ path: join(screenshots, 'courses-mobile.png') });

  await courseHeader.locator('.hd-settings').click();
  await lesson.getByRole('tab', { name: '搜索与顶栏', exact: true }).click();
  await lesson.getByRole('button', { name: /顶栏入口/ }).click();
  await lesson.getByRole('switch', { name: '顶栏显示课程', exact: true }).click();
  await shortcut.waitFor({ state: 'hidden' });
  await lesson.locator('html[data-margin-course]').waitFor({ state: 'detached' });
  await courseHeader.waitFor({ state: 'hidden' });
  await lesson.getByText('B 站课程中心').waitFor();
  assert.equal(await lesson.locator('[data-margin-course-action]').count(), 0);
  assert.equal(await player.getAttribute('data-probe'), 'same-player');

  await toggle.click();
  await courseHeader.waitFor();
  assert.equal(await lesson.locator('#margin-watch-top').count(), 1);
  assert.equal(await player.getAttribute('data-probe'), 'same-player');
  await worker.evaluate(async () => {
    const key = 'margin:settings';
    const saved = await chrome.storage.local.get(key);
    await chrome.storage.local.set({ [key]: { ...saved[key], theme: 'dark' } });
  });
  await lesson.locator('html[data-margin-theme="dark"] #margin-watch-top .app[data-theme="dark"]').waitFor();
  console.log('PASS default off, header toggle, card navigation, section selection, responsive layout and native restore');
} finally {
  await context.close();
}
