import { afterEach, describe, expect, it, vi } from 'vitest';
import { ackSession, canRecallMessage, maxSeq, mergeMessages, messages, msgText, recallMessage, sendText, sessions, type Msg } from '../../src/content/api/msg';

const message: Msg = { sender: 1, type: 1, text: '你好', image: '', ts: 1000, key: '900001234567890123', seq: 1 };
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('原生私信撤回协议', () => {
  it('只允许自己的两分钟内消息，拒绝未来、过期和已撤回消息', () => {
    expect(canRecallMessage(message, 1, 1120)).toBe(true);
    expect(canRecallMessage(message, 1, 1121)).toBe(false);
    expect(canRecallMessage(message, 1, 995)).toBe(true);
    expect(canRecallMessage(message, 1, 970)).toBe(true);
    expect(canRecallMessage(message, 1, 969)).toBe(false);
    expect(canRecallMessage(message, 1, 940)).toBe(false);
    expect(canRecallMessage(message, 2, 1050)).toBe(false);
    expect(canRecallMessage({ ...message, type: 5 }, 1, 1050)).toBe(false);
  });
  it('发送 type 5 与未经 JSON 再编码的长 msg_key，保留 CSRF', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1050000);
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: 0 }))); vi.stubGlobal('fetch', fetcher);
    await recallMessage(1, 2, message, 'test-csrf');
    const body = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    const fields = new URLSearchParams(body[1].body as string);
    expect(fields.get('msg[msg_type]')).toBe('5'); expect(fields.get('msg[content]')).toBe(message.key);
    expect(fields.get('msg[receiver_id]')).toBe('2'); expect(fields.get('csrf')).toBe('test-csrf');
  });
  it('过期不请求，服务端拒绝不把原消息改成已撤回', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1121000); const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    await expect(recallMessage(1, 2, message, 'csrf')).rejects.toThrow('两分钟'); expect(fetcher).not.toHaveBeenCalled();
    vi.setSystemTime(1050000); fetcher.mockResolvedValue(new Response(JSON.stringify({ code: -1 })));
    await expect(recallMessage(1, 2, message, 'csrf')).rejects.toThrow('撤回失败'); expect(message.type).toBe(1);
  });
  it('服务端撤回状态和原始撤回 key 均显示系统提示', async () => {
    expect(msgText(5, message.key)).toEqual({ text: '撤回了一条消息', image: '' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 0, data: { messages: [
      { sender_uid: 1, msg_type: 1, msg_status: 1, content: '{"content":"旧消息"}', timestamp: 1000, msg_key: message.key },
    ] } }))));
    expect((await messages(2))[0]).toMatchObject({ type: 5, key: message.key, image: '' });
  });

  const key = '9223372036854775806', eventKey = '9223372036854775807';
  const original = (status: number) => `{"sender_uid":1,"msg_type":1,"msg_status":${status},"content":"{}","msg_key":${key},"msg_seqno":${key},"timestamp":1000}`;
  const history = (records: string[]) => new Response(`{"code":0,"data":{"messages":[${records.join(',')}]}}`);

  it('发送回执、聊天记录、撤回及已读 POST 均保留服务端的裸 19 位整数', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1050000);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(`{"code":0,"data":{"msg_key":${key}}}`))
      .mockResolvedValueOnce(history([original(0)])).mockResolvedValueOnce(new Response('{"code":0}')).mockResolvedValueOnce(new Response('{"code":0}'));
    vi.stubGlobal('fetch', fetcher);
    expect(await sendText(1, 2, '你好', 'csrf')).toEqual({ ok: true, key });
    const [msg] = await messages(2);
    expect(msg).toMatchObject({ key, seq: key });
    await recallMessage(1, 2, msg, 'csrf');
    await ackSession(2, maxSeq(key, eventKey), 'csrf');
    expect(fetcher.mock.calls[2][1].body.get('msg[content]')).toBe(key);
    expect(fetcher.mock.calls[3][1].body.get('ack_seqno')).toBe(eventKey);
    expect(maxSeq('999', '1000')).toBe('1000');
  });

  it.each([key, JSON.stringify(key), JSON.stringify(JSON.stringify(key)), JSON.stringify(`{"msg_key":${key}}`), `{"msg_key":${key}}`])('撤回控制消息的不同包装 %s 在任一顺序和跨页合并中只显示一次', async content => {
    const control = `{"sender_uid":1,"msg_type":5,"msg_key":${eventKey},"msg_seqno":${eventKey},"timestamp":1010,"content":${content}}`;
    const fetcher = vi.fn(); vi.stubGlobal('fetch', fetcher);
    const expected = { type: 5, key: eventKey, recallTarget: key, ts: 1010, seq: eventKey };
    for (const records of [[control, original(1)], [original(1), control]]) {
      fetcher.mockResolvedValueOnce(history(records));
      const samePage = await messages(2);
      expect(samePage).toHaveLength(1); expect(samePage[0]).toMatchObject(expected);
      fetcher.mockResolvedValueOnce(history([records[0]])).mockResolvedValueOnce(history([records[1]]));
      const combined = mergeMessages(await messages(2), await messages(2));
      expect(combined).toHaveLength(1); expect(combined[0]).toMatchObject(expected);
      fetcher.mockResolvedValueOnce(history([original(0)]));
      expect(mergeMessages(combined, await messages(2))).toEqual(combined);
    }
  });

  it.each([[1, '你撤回了一条消息'], [2, '撤回了一条消息']])('会话预览优先处理撤回而非自动回复，发送者 %s', async (sender, last) => {
    const records = [1, 5].map(type => `{"talker_id":2,"session_type":1,"last_msg":{"sender_uid":${sender},"msg_type":${type},"msg_status":${type === 1 ? 1 : 0},"msg_source":8,"msg_key":${type === 1 ? key : eventKey},"content":"${key}"}}`);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`{"code":0,"data":{"session_list":[${records}]}}`)));
    const page = await sessions(0, '1');
    expect(page.list.map(s => [s.last, s.lastSender, s.lastKey, s.lastTarget])).toEqual([[last, sender, key, undefined], [last, sender, eventKey, key]]);
    expect(page.list.every(s => !s.last.includes('自动回复'))).toBe(true);
  });

  it('根据服务端 Date 对齐本机时间', async () => {
    vi.useFakeTimers(); vi.setSystemTime(1400000);
    const fetcher = vi.fn().mockResolvedValueOnce(new Response('{"code":0,"data":{}}', { headers: { Date: new Date(1050000).toUTCString() } }));
    vi.stubGlobal('fetch', fetcher);
    await messages(2);
    expect(canRecallMessage(message, 1)).toBe(true);
    vi.advanceTimersByTime(71000); expect(canRecallMessage(message, 1)).toBe(false);
  });
});
