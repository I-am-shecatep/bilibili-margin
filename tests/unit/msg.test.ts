import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import * as api from '../../src/content/api/msg';

let calls: {url:string;init?:RequestInit}[];
let route: (url:URL,init?:RequestInit) => unknown;
beforeEach(() => {
  calls = [];
  route = () => ({code:0,data:{}});
  vi.stubGlobal('fetch',vi.fn(async (input:string,init?:RequestInit) => {
    calls.push({url:input,init});
    return new Response(JSON.stringify(route(new URL(input),init)),{status:200,headers:{'content-type':'application/json'}});
  }));
});
afterEach(() => vi.unstubAllGlobals());

const videoUrl = 'https://www.bilibili.com/video/BV1test/';
const target = { type: 1, oid: '12345', root: '324186774463', parent: '324186774464' };

describe('消息评论定位', () => {
  it('跳到新回复并保留大整数 ID 的精度', () => {
    expect(api.jumpUrl('reply', { uri: videoUrl, source_id: '9007199254740993', target_id: 42 }))
      .toBe(videoUrl + '#reply9007199254740993');
  });

  it('没有有效通知 ID 时优先跳到客户端提供的楼中楼回复', () => {
    expect(api.jumpUrl('reply', {
      uri: videoUrl, source_id: '0', target_id: '-1', native_uri: 'bilibili://video/42?comment_root_id=17&comment_secondary_id=18',
    })).toBe(videoUrl + '#reply18');
  });

  it.each(['comment_secondary_id', 'comment_root_id', 'seek_rpid', 'comment_id', 'rpid'])('识别客户端参数 %s', (key) => {
    expect(api.jumpUrl('at', { uri: videoUrl, native_uri: `bilibili://video/42?${key}=42` }))
      .toBe(videoUrl + '#reply42');
  });

  it('动态评论链接替换已有的普通锚点', () => {
    expect(api.jumpUrl('at', { uri: '//t.bilibili.com/123?from=message#old', source_id: '23' }))
      .toBe('https://t.bilibili.com/123?from=message#reply23');
  });

  it('保留已有的评论锚点和站外链接', () => {
    expect(api.jumpUrl('reply', { uri: videoUrl + '#reply5', source_id: 6 })).toBe(videoUrl + '#reply5');
    expect(api.jumpUrl('reply', { uri: 'https://example.com/#old', source_id: 6 })).toBe('https://example.com/#old');
  });

  it('只有评论赞可以用 item_id 作为评论 ID', () => {
    expect(api.jumpUrl('like', { uri: videoUrl, type: 'reply', item_id: '25' })).toBe(videoUrl + '#reply25');
    expect(api.jumpUrl('like', { uri: videoUrl, type: 'video', item_id: 42 })).toBe(videoUrl);
    expect(api.jumpUrl('like', { uri: 'https://www.bilibili.com/read/cv42', type: 'article', item_id: 42 }))
      .toBe('https://www.bilibili.com/read/cv42');
  });

  it('缺少网页链接时从客户端视频链接恢复 av 链接', () => {
    expect(api.jumpUrl('reply', { native_uri: 'bilibili://video/12345?seek_rpid=42' }))
      .toBe('https://www.bilibili.com/video/av12345#reply42');
  });

  it.each([api.replies, api.ats])('%p 返回可回复的目标，缺少根 ID 时使用父评论', async (read) => {
    const item = { business_id: '1', subject_id: target.oid, source_id: target.parent, uri: videoUrl };
    route = () => ({ code: 0, data: { items: [
      { item: { ...item, root_id: target.root } }, { item }, { item: { ...item, subject_id: '0' } },
    ] } });
    const { list } = await read(null);
    expect(list.map(n => n.replyTarget)).toEqual([target, { ...target, root: target.parent }, undefined]);
  });
});

describe('回复通知评论', () => {
  beforeEach(() => vi.stubGlobal('document', { cookie: 'other=value; bili_jct=test-csrf' }));

  it('提交回复字段与 CSRF 并返回服务端的评论', async () => {
    route = () => ({ code: 0, data: { reply: { rpid_str: '9007199254740993', content: { message: '已清理的回复' } } } });
    await expect(api.replyNotice(target, '  谢谢！  ')).resolves.toEqual({ rpid: '9007199254740993', message: '已清理的回复' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.bilibili.com/x/v2/reply/add');
    expect(calls[0].init).toMatchObject({ method: 'POST', credentials: 'include' });
    expect(Object.fromEntries(calls[0].init?.body as URLSearchParams)).toEqual({
      type: '1', oid: target.oid, root: target.root, parent: target.parent, message: '谢谢！', plat: '1', csrf: 'test-csrf',
    });
  });

  it('空白回复不发出请求', async () => {
    await expect(api.replyNotice(target, ' \n ')).rejects.toThrow('回复内容不能为空');
    expect(calls).toHaveLength(0);
  });

  it('保留接口错误', async () => {
    route = () => ({ code: -111, message: 'CSRF 校验失败' });
    await expect(api.replyNotice(target, '谢谢！')).rejects.toThrow('CSRF 校验失败');
  });
});

describe('消息未读处理',() => {
  it('拒绝把失败的私信 ACK 计为成功',async () => {
    route = () => ({code:-111,message:'csrf failed'});
    await expect(api.ackSession(8,12,'csrf')).rejects.toThrow('csrf failed');
  });
  it('会话分页超过25页仍处理到末页',async () => {
    let page = 0;
    route = (url) => url.pathname.endsWith('get_sessions') ? {code:0,data:{has_more:++page<26,session_list:[{talker_id:page,session_type:1,unread_count:1,max_seqno:10,session_ts:1000-page}]}} : {code:0};
    expect(await api.readAllSessions('csrf',() => {})).toBe(26);
    expect(calls.filter(c=>c.url.includes('update_ack'))).toHaveLength(26);
  });
  it('不传进度回调也会返回已处理数量',async () => {
    route = (url) => url.pathname.endsWith('get_sessions') ? {code:0,data:{has_more:false,session_list:[{talker_id:1,session_type:1,unread_count:1,max_seqno:10}]}} : {code:0};
    expect(await api.readAllSessions('csrf')).toBe(1);
  });
  it('拒绝把停滞的分页误报为全部完成',async () => {
    route = () => ({code:0,data:{has_more:true,session_list:[{session_ts:100,session_type:1,unread_count:0}]}});
    await expect(api.readAllSessions('csrf')).rejects.toThrow('未完成');
    expect(calls).toHaveLength(2);
  });
  it('系统未读游标取个人通知与公告中的最新值并保留精度',async () => {
    route = (url) => ({code:0,data:{system_notify_list:url.pathname.includes('unified') ? [{id:2,cursor:'9007199254740995',time_at:'2026-11-01 10:00:00'}] : [{id:1,cursor:'9007199254740993',time_at:'2026-11-02 10:00:00'}]}});
    const page = await api.system('csrf',null);
    expect(page.top).toBe('9007199254740995');
    await api.systemRead(page.top!,'csrf');
    expect(new URL(calls.at(-1)!.url).searchParams.get('cursor')).toBe('9007199254740995');
  });
  it('不拿系统通知ID充当已读游标',async () => {
    route = () => ({code:0,data:{system_notify_list:[{id:999,time_at:'2026-11-01 10:00:00'}]}});
    const page = await api.system('csrf',null);
    await api.systemRead(page.top!,'csrf');
    expect(calls.some(c=>c.url.includes('update_cursor'))).toBe(false);
  });
  it('全部已读覆盖五类且只提交获取到的游标',async () => {
    route = (url) => url.pathname.includes('query_') ? {code:0,data:{system_notify_list:[{cursor:'123'}]}} : {code:0,data:{}};
    expect(await api.readAllMessages('csrf')).toEqual([]);
    for (const path of ['/x/msgfeed/reply','/x/msgfeed/at','/x/msgfeed/like','/session_svr/v1/session_svr/get_sessions','/x/sys-msg/update_cursor']) expect(calls.some(c=>new URL(c.url).pathname===path)).toBe(true);
    for (const c of calls.filter(c=>c.url.includes('/x/msgfeed/'))) expect(new URL(c.url).searchParams.get('platform')).toBe('web');
  });
  it('分类失败不会阻止其他类别，失败类别被返回',async () => {
    route = (url) => url.pathname.endsWith('/like') || url.pathname.includes('query_unified') ? {code:-1,message:'unavailable'} : {code:0,data:{}};
    expect((await api.readAllMessages('csrf')).sort()).toEqual(['like','system']);
    expect(calls.some(c=>c.url.includes('/at?'))).toBe(true);
  });
  it('读取未读失败时不伪造零未读',async () => {
    route = () => ({code:-101,message:'not logged in'});
    await expect(api.unread()).rejects.toThrow('not logged in');
  });
});
