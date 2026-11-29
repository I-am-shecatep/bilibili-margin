import { describe, expect, it } from 'vitest';
import { decimalId, parseJson, positiveId, readJson } from '../../src/shared/json';

describe('精确十进制 ID', () => {
  it('解码裸整数及已加引号的值，嵌套内容单独解码', async () => {
    const nested = '{"msg_key":9223372036854775807,"text":"nested"}';
    const raw = '{"a":[{"msg_key":9007199254740992},{"msg_key":9007199254740993},'
      + '{"msg_key":"9007199254740993"}],"content":' + JSON.stringify(nested) + '}';
    const result = await readJson(new Response(raw));
    expect(result.a.map((x: { msg_key: string }) => x.msg_key)).toEqual(['9007199254740992', '9007199254740993', '9007199254740993']);
    expect(result.content).toBe(nested);
    expect(parseJson(result.content).msg_key).toBe('9223372036854775807');
  });

  it('识别转义的键，跳过字符串内的伪字段，保留非 ID 数字的类型', () => {
    const text = 'say "aid":9007199254740993 and \\"id":9223372036854775807';
    const result = parseJson('{"\\u0061id"\n:\t9223372036854775807,"text":' + JSON.stringify(text)
      + ',"mid":23,"duration":1234567890123456,"count":9007199254740992,"width":1200,"timestamp":1700000000123456,'
      + '"obj":{"id":1234567890123456.5,"cid":1234567890123456e-3}}');
    expect(result).toEqual({ aid: '9223372036854775807', text, mid: 23, duration: 1234567890123456,
      count: 9007199254740992, width: 1200, timestamp: 1700000000123456, obj: { id: 1234567890123456.5, cid: 1234567890123456e-3 } });
    expect(() => parseJson('{"id":9007199254740993x}')).toThrow(SyntaxError);
  });

  it('按接口扩展游标字段，拒绝已经失真的数值输入', () => {
    expect(parseJson('{"max":18446744073709551615}', ['max']).max).toBe('18446744073709551615');
    expect(decimalId('0009007199254740993')).toBe('9007199254740993');
    expect(decimalId(Number.MAX_SAFE_INTEGER + 1)).toBeUndefined();
    expect(positiveId('0')).toBeUndefined();
    expect(positiveId('42x')).toBeUndefined();
  });
});
