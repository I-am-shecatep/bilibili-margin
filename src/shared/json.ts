/**
 * Bilibili API JSON parsing and ID normalization: before parsing, long numeric literals of 16+ digits under known ID keys are converted to strings to avoid number precision loss.
 * Shared by the content script's API layer and the background service worker; decimalId/positiveId do not restore already-rounded numbers.
 */
export type BiliId = string | number;

const idKeys = new Set([
  'msg_key', 'msg_seqno', 'max_seqno', 'ack_seqno', 'cursor', 'rpid', 'rpid_str', 'comment_id',
  'dynamic_id', 'dyn_id', 'oid', 'aid', 'cid', 'epid', 'media_id', 'fid', 'mid', 'uid',
  'sender_uid', 'receiver_id', 'source_id', 'target_id', 'root_id', 'subject_id', 'item_id',
  'rid', 'idx', 'id', 'talker_id', 'roomid', 'room_id', 'season_id', 'series_id', 'tagid',
  'author_mid', 'upMid', 'up_id', 'first_cid', 'src_id', 'host_mid', 'offset', 'update_baseline',
  'dyn_id_str', 'dynamic_id_str', 'id_str', 'comment_id_str', 'comment_root_id', 'comment_secondary_id',
  'opus_id', 'vote_id', 'reserve_id', 'up_mid', 'src_media_id', 'tar_media_id',
]);

// Consume whole string tokens, including escapes, so quoted message text can never look like a key.
// The lookahead excludes fractions and exponents. JSON.parse still validates the complete document.
const token = /("(?:[^"\\]|\\.)*")(?:([ \t\r\n]*:[ \t\r\n]*)(-?[1-9]\d{15,})(?=[ \t\r\n]*[,}]))?/g;
const hasLongDigits = /[1-9]\d{15}/;
export function parseJson<T = ReturnType<typeof JSON.parse>>(text: string, extraIdKeys: readonly string[] = []): T {
  if (!hasLongDigits.test(text)) return JSON.parse(text);
  return JSON.parse(text.replace(token, (match, key: string, colon?: string, digits?: string) => {
    if (digits === undefined) return match;
    const name = key.includes('\\') ? JSON.parse(key) : key.slice(1, -1);
    return idKeys.has(name) || extraIdKeys.includes(name) ? key + colon + '"' + digits + '"' : match;
  }));
}

export async function readJson<T = ReturnType<typeof JSON.parse>>(response: Response, extraIdKeys?: readonly string[]): Promise<T> {
  return parseJson<T>(await response.text(), extraIdKeys);
}

/** Never turn an already rounded numeric input back into a plausible identifier. */
export function decimalId(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;
  return typeof value === 'string' && /^\d+$/.test(value) ? value.replace(/^0+(?=\d)/, '') : undefined;
}

export function positiveId(value: unknown): BiliId | undefined {
  const id = decimalId(value);
  return id && id !== '0' ? (typeof value === 'number' ? value : id) : undefined;
}
