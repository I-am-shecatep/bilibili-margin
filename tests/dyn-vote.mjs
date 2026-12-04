// 动态页直接投票：列表接口只给 vote_id，卡片要自己取选项、提交投票并切到结果视图；详情页的原生投票卡要跟主题。
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { apiBody, feedVoteItem, installMocks, voteMock } from './mocks.mjs';

const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/dyn-vote');
mkdirSync(out, { recursive: true });
const ext = resolve(process.env.SMOKE_EXT || 'dist');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-dyn-vote-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true, viewport: { width: 1440, height: 1000 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const results = [], errors = [];
let worker, loggedIn = true, account = 1, voteInfoFails = false, rejectVote = false, expiresSoon = false;
const seed = (patch) => worker.evaluate(async (patch) => { const saved = (await chrome.storage.local.get('margin:settings'))['margin:settings']; await chrome.storage.local.set({ 'margin:settings': { ...saved, ...patch } }); }, patch);
const check = async (name, run) => { try { await run(); results.push({ name, passed: true }); console.log(`PASS ${name}`); } catch (e) { results.push({ name, passed: false, error: e.message }); console.log(`FAIL ${name}: ${e.message}`); } };
try {
  await installMocks(ctx, async (url) => {
    if (new URL(url).pathname === '/x/web-interface/nav') return { ...apiBody(url), data: { ...apiBody(url).data, mid: account, isLogin: loggedIn } };
    if (url.includes('/x/vote/do_vote') && rejectVote) return { code: -400, message: '暂时无法投票' };
    if (url.includes('web-dynamic/v1/feed/all') && !url.includes('/update')) { const body = apiBody(url); body.data.items = [...body.data.items, feedVoteItem()]; return body; }
    if (url.includes('/x/vote/vote_info') && voteInfoFails) return { code: -400, message: '投票不存在' };
    if (url.includes('/x/vote/vote_info') && expiresSoon) voteMock.info.end_time = String(Math.floor(Date.now() / 1000) + 4);
    return null;
  });
  await ctx.addCookies([{ name: 'bili_jct', value: 'test-csrf', domain: '.bilibili.com', path: '/' }]);
  worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  await seed({ intro: false, weather: false, footprint: false, feedLayout: 'classic', feedFollowList: true, bg: { mode: 'off' }, theme: 'dark' });
  const page = await ctx.newPage(); page.on('pageerror', (e) => errors.push(e.message));
  const initialPages = ctx.pages().length;
  const card = () => page.locator('#margin-root .dy-vote').first();
  // 卡片在 Shadow DOM 里，waitForFunction 要自己穿透 shadowRoot
  const voteState = (expected) => page.waitForFunction((expected) => document.getElementById('margin-root')?.shadowRoot?.querySelector('.dy-vote')?.getAttribute('data-state') === expected, expected);
  const openFeed = async (state = 'open') => {
    // 跨刷新和切换账号时保留扩展存储，验证各自的已投记录。
    await page.goto('https://t.bilibili.com/'); await card().waitFor(); if (state) await voteState(state);
  };

  voteMock.reset();
  await openFeed();
  await check('列表页投票卡：8 个选项、参与人数、未选时投票按钮禁用', async () => {
    assert.equal(await card().getAttribute('data-state'), 'open');
    assert.equal(await card().locator('.dy-vote-opt').count(), 8);
    assert((await card().locator('.dy-vote-title').textContent()).includes('处理器'));
    assert((await card().locator('.dy-vote-meta').textContent()).includes('4485 人参与'));
    assert.equal(await card().locator('.dy-vote-btn').isDisabled(), true);
    assert.equal(await card().locator('input[type=radio]').count(), 8);
  });
  await card().scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(out, 'feed-open-dark.png') });

  await check('单选：选 B → 投票 → JSON 体 votes:[2] + 查询串 csrf，卡片切到结果视图并标出我投的项', async () => {
    await card().locator('.dy-vote-opt').nth(1).click();
    assert.equal(await card().locator('.dy-vote-btn').isEnabled(), true);
    await card().locator('.dy-vote-btn').evaluate(button => { button.click(); button.click(); });
    await voteState('voted');
    assert.equal(voteMock.casts.length, 1, '重复点击只提交一次');
    assert.deepEqual(voteMock.casts.at(-1), { vote_id: '22363918', votes: [2], csrf: 'test-csrf' });
    assert.equal(await card().locator('.dy-vote-opt[data-mine]').count(), 1);
    assert((await card().locator('.dy-vote-opt[data-mine] .dy-vote-opt-text').textContent()).startsWith('B.'));
    assert.equal(await card().locator('input:disabled').count(), 8);
    // 1395 / (4481 + 1) ≈ 31%
    assert.equal(await card().locator('.dy-vote-opt[data-mine] .dy-vote-pct').textContent(), '31%');
    assert.equal(await card().locator('.dy-vote-opt[data-max] .dy-vote-opt-text').textContent(), (await card().locator('.dy-vote-opt').nth(3).locator('.dy-vote-opt-text').textContent()).trim());
    const link = card().locator('a.dy-vote-btn');
    assert.equal(await link.getAttribute('href'), 'https://www.bilibili.com/opus/900900');
    assert((await link.textContent()).includes('已投'));
    assert((await card().locator('.dy-vote-time').textContent()).startsWith('剩 '));
  });
  await page.screenshot({ path: join(out, 'feed-voted-dark.png') });

  await check('刷新后接口不再返回 my_votes，仍凭本地记录显示已投', async () => {
    voteMock.info.my_votes = []; // 线上 vote_info 只在刚投完的那次返回 my_votes
    await openFeed('voted');
    assert.equal(await card().locator('.dy-vote-opt[data-mine]').count(), 1);
    assert((await card().locator('.dy-vote-opt[data-mine] .dy-vote-opt-text').textContent()).startsWith('B.'));
  });

  await check('切换账号和退出后不继承投票，切换后提交会先刷新该账号状态', async () => {
    account = 2;
    await openFeed();
    assert.equal(await card().locator('input:checked').count(), 0);
    await card().locator('.dy-vote-opt').first().click();
    account = 1;
    await card().locator('button.dy-vote-btn').click();
    await voteState('voted');
    assert.equal(voteMock.casts.length, 1);
    loggedIn = false;
    await openFeed();
    assert.equal(await card().locator('input:checked').count(), 0);
    loggedIn = true; account = 2;
  });

  await check('多选：choice_cnt=2 时是复选框，可投两项', async () => {
    voteMock.reset(); voteMock.info.choice_cnt = 2;
    await openFeed();
    assert.equal(await card().locator('input[type=checkbox]').count(), 8);
    assert((await card().locator('.dy-vote-meta').textContent()).includes('多选'));
    await card().locator('.dy-vote-opt').nth(0).click();
    await card().locator('.dy-vote-opt').nth(4).click();
    assert.equal(await card().locator('.dy-vote-opt input:disabled').count(), 6);
    assert.equal(ctx.pages().length, initialPages, '点击投票标签不会打开动态详情');
    rejectVote = true;
    await card().locator('.dy-vote-btn').click();
    await card().getByText('暂时无法投票').waitFor();
    assert.equal(await card().locator('input:checked').count(), 2);
    assert.equal(voteMock.casts.length, 0);
    rejectVote = false;
    await card().locator('.dy-vote-btn').click();
    await voteState('voted');
    assert.deepEqual(voteMock.casts.at(-1).votes, [1, 5]);
    assert.equal(await card().locator('.dy-vote-opt[data-mine]').count(), 2);
  });

  await check('已结束：只显示结果，没有投票按钮', async () => {
    voteMock.reset(); voteMock.info.end_time = String(Math.floor(Date.now() / 1000) - 3600);
    await openFeed('ended');
    assert.equal(await card().getAttribute('data-state'), 'ended');
    assert.equal(await card().locator('.dy-vote-pct').count(), 8);
    assert.equal(await card().locator('button.dy-vote-btn').count(), 0);
    assert.equal((await card().locator('.dy-vote-time').textContent()), '已结束');
  });

  await check('停留期间到期：提交前刷新结束态，草稿不计作已投', async () => {
    account = 3; voteMock.reset(); expiresSoon = true;
    try {
      await openFeed();
      await card().locator('.dy-vote-opt').first().click();
      await new Promise(resolve => setTimeout(resolve, Math.max(0, Number(voteMock.info.end_time) * 1000 - Date.now() + 30)));
      await card().locator('button.dy-vote-btn').click();
      await voteState('ended');
      assert.equal(await card().locator('input:checked').count(), 0);
      assert.equal(voteMock.casts.length, 0);
    } finally { expiresSoon = false; }
  });

  await check('未登录：点投票提示去登录，不发请求', async () => {
    voteMock.reset(); loggedIn = false; const before = voteMock.casts.length;
    await openFeed();
    await card().locator('.dy-vote-opt').nth(2).click();
    await card().locator('.dy-vote-btn').click();
    await page.getByText('登录后才能投票').waitFor();
    assert.equal(voteMock.casts.length, before);
    loggedIn = true;
  });

  await check('详情请求失败：退化成指向 opus 页的链接卡', async () => {
    voteMock.reset(); voteInfoFails = true;
    await openFeed(null);
    await card().locator('a.dy-article').waitFor();
    assert.equal(await card().locator('a.dy-article').getAttribute('href'), 'https://www.bilibili.com/opus/900900');
    voteInfoFails = false;
  });

  await check('详情页：原生投票卡跟主题（暗色 / 亮色），已投态的百分比条用强调色', async () => {
    await page.goto('https://www.bilibili.com/opus/1276690436218421250');
    const box = page.locator('.opus-module-content .vote-card-container');
    await box.waitFor();
    const style = () => box.evaluate((el) => {
      const cs = getComputedStyle(el), opt = el.querySelector('.vote-card-option'), title = el.querySelector('.vote-card-title');
      const token = document.createElement('span');
      token.style.cssText = 'background-color:var(--m-chip);border:1px solid var(--m-line)';
      el.append(token);
      const expectedChip = getComputedStyle(token).backgroundColor, expectedLine = getComputedStyle(token).borderColor;
      token.remove();
      return { expectedChip, expectedLine, bg: cs.backgroundColor, radius: cs.borderRadius, opt: getComputedStyle(opt).backgroundColor, optBorder: getComputedStyle(opt).borderColor, title: getComputedStyle(title).color, titleFont: getComputedStyle(title).fontFamily };
    });
    const dark = await style();
    assert.equal(dark.bg, 'rgb(26, 26, 28)'); assert.equal(dark.radius, '16px');
    assert.equal(dark.opt, dark.expectedChip); assert.equal(dark.optBorder, dark.expectedLine);
    assert.equal(dark.title, 'rgb(237, 237, 238)'); assert(dark.titleFont.includes('Serif'));
    await box.scrollIntoViewIfNeeded(); await page.locator('#margin-aside').waitFor({ state: 'attached' }).catch(() => {});
    await page.screenshot({ path: join(out, 'opus-vote-dark.png') });
    // 已投态：按原生模板补上百分比条和百分比文字
    await box.evaluate((el) => {
      el.classList.add('voted');
      el.querySelectorAll('.vote-card-option').forEach((o, i) => {
        const pct = [1, 31, 0, 32, 9, 1, 1, 25][i];
        o.classList.toggle('selected', i === 1); o.querySelector('.vote-option-checkbox')?.remove();
        o.insertAdjacentHTML('afterbegin', `<div class="vote-option-progress-bg ${i === 3 ? 'highest-vote' : ''}" style="width:${pct}%"></div>`);
        o.insertAdjacentHTML('beforeend', `<span class="vote-option-percentage ${i === 3 ? 'highest-vote' : ''}">${pct}%</span>`);
      });
    });
    const bars = await box.evaluate((el) => [...el.querySelectorAll('.vote-option-progress-bg')].map((b) => getComputedStyle(b).backgroundColor));
    assert.notEqual(bars[0], bars[3], 'highest-vote bar should differ from a normal bar');
    await page.screenshot({ path: join(out, 'opus-vote-voted-dark.png') });
    await seed({ theme: 'light' });
    await page.waitForFunction(() => document.documentElement.dataset.marginTheme === 'light');
    const light = await style();
    assert.equal(light.bg, 'rgb(255, 255, 255)'); assert.equal(light.title, 'rgb(23, 24, 26)');
    await page.screenshot({ path: join(out, 'opus-vote-light.png') });
  });
  assert.deepEqual(errors, []);
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ results, errors, casts: voteMock.casts }, null, 2));
  await ctx.close();
}
if (results.some((r) => !r.passed)) process.exitCode = 1;
console.log(JSON.stringify({ passed: results.filter((r) => r.passed).length, failed: results.filter((r) => !r.passed).length }));
