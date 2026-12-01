// 消息中心被动轮询 / 窗口聚焦在已翻页或已往下滚时只更新未读角标，不清空列表、不跳回顶部；在第 1 页顶部有新未读时自动刷新并保留滚动位置。
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installMocks } from './mocks.mjs';

const out = resolve(process.env.SMOKE_OUT || 'tests/artifacts/message-refresh');
mkdirSync(out, { recursive: true });
const ext = resolve(process.env.SMOKE_EXT || 'dist');
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'margin-msg-refresh-')), {
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: 'chromium' }),
  headless: true, viewport: { width: 1280, height: 600 },
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});

const results = [], errors = [];
const now = Math.floor(Date.now() / 1000);
const replyItem = (id, text, offset, video = 1) => ({
  id, counts: 1, is_multi: 0,
  reply_time: now - offset,
  user: { mid: 2000 + video, nickname: `读者${video}`, avatar: 'https://i0.hdslb.com/bfs/face/test.jpg' },
  item: {
    type: 'video', business: '视频', business_id: 1, subject_id: video, root_id: 0, target_id: 0, source_id: 3000 + id,
    title: `测试视频 ${video}`, source_content: text, uri: `https://www.bilibili.com/video/av${video}`,
  },
});
// 两个视频共 14 条新评论，接口给出六条通知，每条只附一份作者、正文和评论 ID。
const newNotices = [
  { ...replyItem(1, '第一页回复 1', 60), counts: 6, is_multi: 1 },
  { ...replyItem(2, '第二个视频的评论', 120, 2), counts: 4 },
  replyItem(3, '同一人同秒发的相同文字', 180),
  replyItem(4, '同一人同秒发的相同文字', 180),
  replyItem(5, '另一条一级评论', 240, 2),
  { ...replyItem(6, '跨页交界的评论', 300, 2), id: '9007199254740993' },
];
const boundary = newNotices.at(-1);
let unreadReply = 14;
let latestReply = '';
let replyCalls = 0;

try {
  await installMocks(ctx, (raw) => {
    const u = new URL(raw);
    if (u.pathname.endsWith('msgfeed/unread')) {
      return { code: 0, data: { reply: unreadReply, at: 0, like: 3, sys_msg: 0 } };
    }
    if (u.pathname.endsWith('single_unread')) {
      return { code: 0, data: { follow_unread: 0, unfollow_unread: 0 } };
    }
    if (u.pathname.endsWith('/x/msgfeed/reply')) {
      replyCalls++;
      if (!u.searchParams.has('id')) {
        unreadReply = 0;
        const items = [
          ...(latestReply ? [replyItem(99, latestReply, 10)] : []),
          ...newNotices,
        ];
        return { code: 0, data: { items, cursor: { id: boundary.id, time: boundary.reply_time, is_end: false } } };
      }
      assert.equal(u.searchParams.get('id'), boundary.id);
      assert.equal(u.searchParams.get('reply_time'), String(boundary.reply_time));
      return {
        code: 0,
        data: {
          items: [boundary, ...Array.from({ length: 6 }, (_, i) => replyItem(20 + i, `第二页旧回复 ${i + 1}`, 1200 + i * 60))],
          cursor: { id: 25, time: now - 1500, is_end: true },
        },
      };
    }
  });

  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  await worker.evaluate(() => chrome.storage.local.set({
    'margin:settings': { intro: false, weather: false, footprint: false, bg: { mode: 'off' }, theme: 'dark', msgRemind: true },
  }));

  const home = ctx.pages()[0];
  await home.goto('https://www.bilibili.com/');
  const inbox = home.locator('.et-btn[href^="https://message.bilibili.com"]');
  await inbox.locator('.et-badge').getByText('17', { exact: true }).waitFor();
  await inbox.hover();
  const replies = home.locator('.dp-row', { hasText: '回复我的' });
  await replies.locator('.dp-count').getByText('14', { exact: true }).waitFor();
  const [page] = await Promise.all([ctx.waitForEvent('page'), replies.click()]);
  page.on('pageerror', (e) => errors.push(e.message));
  const root = page.locator('#margin-root');
  const app = root.locator('.app');
  await root.locator('.ms-text', { hasText: '第一页回复 1' }).first().waitFor();
  const rows = root.locator('article.ms-row');
  assert.deepEqual(await rows.locator('.ms-text').allTextContents(), newNotices.map(n => n.item.source_content));
  assert.deepEqual(await rows.locator('.ms-obj').evaluateAll(links => links.map(a => a.href)),
    newNotices.map(n => `${n.item.uri}#reply${n.item.source_id}`));
  const summaries = (await rows.locator('.ms-verb').allTextContents()).slice(0, 2);

  // 1) 点击「加载更多」翻到第 2 页并往下滚，等待超过 10s 去抖窗口后触发被动聚焦刷新：
  //    不能清空已翻页列表或弹回顶部，同时仍应更新左侧未读红点。
  await root.locator('.ms-more').click();
  await root.locator('.ms-text', { hasText: '第二页旧回复 1' }).waitFor();
  assert.deepEqual({ summaries, boundaryRows: await rows.filter({ hasText: boundary.item.source_content }).count() }, {
    summaries: ['等人对我的视频发表了 6 条评论', '对我的视频发表了 4 条评论'], boundaryRows: 1,
  });
  assert.equal(await rows.count(), newNotices.length + 6);
  assert.equal(await root.locator('.ms-more').isHidden(), true);
  results.push('17 total unread, 14 replies on two videos, six feed notices with independent comment links and no repeated page boundary');
  await app.evaluate((el) => { el.scrollTop = 600; });
  const beforeScroll = await app.evaluate((el) => el.scrollTop);
  assert.ok(beforeScroll >= 500, `expected .app scrollTop >= 500, got ${beforeScroll}`);

  await page.waitForTimeout(10_300);
  const callsBeforePaginatedPoll = replyCalls;
  unreadReply = 2;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await root.locator('.ms-item[data-view="reply"] .ms-n').getByText('2', { exact: true }).waitFor();
  await page.waitForTimeout(200);
  assert.equal(replyCalls, callsBeforePaginatedPoll, 'passive refresh must not wipe paginated list');
  assert.equal(await root.locator('.ms-text', { hasText: '第二页旧回复 1' }).count(), 1);
  assert.equal(await app.evaluate((el) => el.scrollTop), beforeScroll);
  results.push('passive refresh updates unread badge without wiping paginated items or resetting scrollTop');

  // 2) 重选当前分类属于主动刷新，不受 10s 去抖限制，立即重拉第 1 页。
  unreadReply = 0;
  await root.locator('.ms-item[data-view="reply"]').click();
  await page.waitForFunction(() => !document.getElementById('margin-root')?.shadowRoot?.textContent?.includes('第二页旧回复 1'));
  await root.locator('.ms-text', { hasText: '第一页回复 1' }).first().waitFor();
  results.push('re-selecting the current category triggers immediate manual refresh');

  // 3) 停在第 1 页顶部附近（scrollTop = 20）时：无新未读不无谓重拉；有新未读则自动刷新并在渲染后恢复 .app.scrollTop。
  await app.evaluate((el) => { el.scrollTop = 20; });
  await page.waitForTimeout(10_300);
  const callsBeforeIdlePoll = replyCalls;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(200);
  assert.equal(replyCalls, callsBeforeIdlePoll, 'passive poll without new unread should not re-fetch list');

  unreadReply = 1;
  latestReply = '刚刚到达的新回复';
  await page.waitForTimeout(10_300);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await root.locator('.ms-text', { hasText: '刚刚到达的新回复' }).waitFor();
  assert.equal(await app.evaluate((el) => el.scrollTop), 20);
  results.push('passive refresh reloads page 1 near top only when unread arrives and restores .app scrollTop');

  assert.deepEqual(errors, []);
  results.forEach((r) => console.log('PASS ' + r));
} finally {
  writeFileSync(join(out, 'results.json'), JSON.stringify({ results, errors }, null, 2));
  await ctx.close();
}
