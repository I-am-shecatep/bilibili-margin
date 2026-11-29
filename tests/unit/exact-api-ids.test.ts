import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFolder, deleteFolder, folderVideos, removeFolderVideo, transferFolderVideo } from '../../src/content/api/fav';
import { deleteHistory, historyList } from '../../src/content/api/history';
import { removeWatchLater, watchLater } from '../../src/content/api/search';
import { toDyn } from '../../src/content/api/dyn';
import { resumeTarget } from '../../src/content/api/watchlater-resume';
import { toAppItem } from '../../src/shared/app-feed';
import { parseJson } from '../../src/shared/json';

const first = '9007199254740992123';
const second = '9007199254740992124';
const owner = '9007199254740992125';
const request = vi.fn<typeof fetch>();
const reply = (raw: string) => new Response(`{"code":0,"data":${raw}}`);
const body = () => new URLSearchParams(request.mock.lastCall![1]!.body as URLSearchParams);
beforeEach(() => {
  request.mockReset();
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('document', { cookie: 'bili_jct=test' });
});
afterEach(() => vi.unstubAllGlobals());

it('returns the exact created folder and submits the same media, owner and folder IDs on every mutation', async () => {
  request.mockResolvedValueOnce(reply(`{"isLogin":true,"mid":${owner}}`))
    .mockResolvedValueOnce(reply(`{"id":${first}}`))
    .mockResolvedValueOnce(reply(`{"medias":[{"id":${second},"bvid":"BVtest","type":2,"attr":0}],"has_more":false}`))
    .mockImplementation(async () => reply('{}'));
  const folder = await createFolder('收藏', false);
  expect(folder).toMatchObject({ id: first, mid: owner });
  const video = (await folderVideos(folder.id, 1)).list[0];
  expect(video.aid).toBe(second);
  await transferFolderVideo('copy', folder, { ...folder, id: second }, video.aid!);
  expect(Object.fromEntries(body())).toMatchObject({ src_media_id: first, tar_media_id: second, mid: owner, resources: second + ':2' });
  await removeFolderVideo(first, second);
  expect(body().get('resources')).toBe(second + ':2');
  await deleteFolder(first);
  expect(body().get('media_ids')).toBe(first);
});

it.each([Number.MAX_SAFE_INTEGER + 1, -1, 0, '0', '1e19', '12.5', ' 123'])('rejects a damaged folder or resource identifier %s', async id => {
  await expect(removeFolderVideo(id, second)).rejects.toThrow();
  await expect(removeFolderVideo(first, id)).rejects.toThrow();
  await expect(deleteFolder(id)).rejects.toThrow();
  const folder = { id: first, mid: owner, title: '', count: 0, cover: '', isDefault: false, isPrivate: false };
  await expect(transferFolderVideo('move', { ...folder, id }, folder, second)).rejects.toThrow();
  await expect(transferFolderVideo('copy', folder, { ...folder, id }, second)).rejects.toThrow();
  await expect(folderVideos(id, 1)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

it('reads and deletes adjacent bare OID/EPID values and paginates with the unrounded cursor', async () => {
  request.mockResolvedValueOnce(reply(`{"list":[{"history":{"business":"archive","oid":${first},"bvid":"BVtest"}},{"history":{"business":"pgc","epid":${second}}}],"cursor":{"max":${owner},"view_at":123,"business":"archive"}}`))
    .mockResolvedValueOnce(reply('{"list":[]}'))
    .mockImplementation(async () => reply('{}'));
  const { list, cursor } = await historyList('all', null);
  expect(list.map(x => x.kid)).toEqual(['archive_' + first, 'pgc_' + second]);
  expect(cursor).toMatchObject({ max: owner, view_at: 123 });
  await historyList('all', cursor);
  expect(new URL(String(request.mock.lastCall![0])).searchParams.get('max')).toBe(owner);
  await deleteHistory(list[1].kid);
  expect(body().get('kid')).toBe('pgc_' + second);
  for (const bad of ['archive_-1', 'live_2.5', 'pgc_1e19', 'archive_1&kid=live_2']) await expect(deleteHistory(bad)).rejects.toThrow();
  await expect(historyList('all', { max: Number.MAX_SAFE_INTEGER + 1, view_at: 1, business: 'archive' })).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(3);
});

it('preserves Watch Later IDs through deletion and matches a quoted CID with a numeric part', async () => {
  request.mockResolvedValueOnce(reply(`{"list":[{"aid":${first},"owner":{"mid":${owner}},"duration":98}]}`))
    .mockResolvedValueOnce(reply('{}'));
  const [item] = (await watchLater())!;
  expect(item).toMatchObject({ aid: first, mid: owner, duration: 98 });
  expect(await removeWatchLater(item.aid)).toBe(true);
  expect(body().get('aid')).toBe(first);
  const url = new URL('https://www.bilibili.com/list/watchlater?bvid=BVtest');
  expect(resumeTarget(url, { bvid: 'BVtest', pages: [{ page: 2, cid: 123 }] },
    [{ view_at: 1, history: { bvid: 'BVtest', business: 'archive', cid: '123', page: 2 } }], 2)?.searchParams.get('p')).toBe('2');
});

it('keeps exact App feed IDs and parses embedded live JSON, discarding unsafe dynamic jumps', () => {
  const item = toAppItem(parseJson(`{"goto":"av","card_goto":"av","bvid":"BVtest","idx":${first},"args":{"up_id":${owner}},"player_args":{"cid":${second},"aid":${first},"duration":45}}`));
  expect(item).toMatchObject({ mid: owner, cid: second, idx: first, aid: first, duration: 45 });
  const live = toDyn({ id_str: first, modules: { module_dynamic: { major: { live_rcmd: { content: `{"live_play_info":{"room_id":${second}}}` } } } } });
  expect(live?.live?.url).toBe('https://live.bilibili.com/' + second);
  for (const jump_url of ['javascript:alert(1)', 'data:text/plain,test', 'https://name:pass@example.com']) {
    const dynamic = toDyn({ id_str: first, modules: { module_dynamic: { major: { common: { jump_url } } } } });
    expect(dynamic?.link?.url).toBe('');
    expect(dynamic?.url).toBe('https://www.bilibili.com/opus/' + first);
  }
});
