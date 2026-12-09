/**
 * MARGIN · Listening queue: a cross-tab shared to-play video queue (localStorage, cap 200, writes serialized via navigator.locks).
 * Read/written by Listening Mode (music-mode) and the watch page; nextTrack supports list / shuffle / single modes.
 */
import { parseVideoUrl, readVideoPosition, type VideoPosition } from '../shared/video-modal';

export const queueKey = 'margin:listen-queue';
export type QueueMode = 'list' | 'shuffle' | 'single';

export function readQueue(): VideoPosition[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(queueKey) || '[]');
    if (!Array.isArray(data)) return [];
    const entries = new Map<string, VideoPosition>();
    for (const raw of data.slice(0, 200)) {
      const item = readVideoPosition(raw);
      if (item && !entries.has(item.bvid)) entries.set(item.bvid, item);
    }
    return [...entries.values()];
  } catch { return []; }
}

export async function editQueue(item: VideoPosition, remove = false): Promise<string> {
  return navigator.locks.request(queueKey, () => {
    let queue = readQueue();
    if (remove) queue = queue.filter(entry => entry.bvid !== item.bvid);
    else {
      if (queue.some(entry => entry.bvid === item.bvid)) return '已在聆听列表中';
      if (queue.length >= 200) return '列表已满（200 首）';
      queue.push(item);
    }
    localStorage.setItem(queueKey, JSON.stringify(queue));
    window.dispatchEvent(new Event(queueKey));
    return remove ? '已从列表移除' : '已加入聆听列表';
  });
}

export async function addCurrentTrack(): Promise<string> {
  const item = parseVideoUrl(location.href);
  if (!item) return '请在普通视频页加入聆听列表';
  item.title = (document.querySelector('.video-title')?.textContent || document.title).trim().slice(0, 200);
  item.t = 0;
  return editQueue(item).catch(() => '保存聆听列表失败');
}

export function nextTrack(queue: VideoPosition[], current: string, mode: QueueMode, heard: Set<string>) {
  if (!queue.length) return;
  const index = queue.findIndex(item => item.bvid === current);
  if (mode !== 'shuffle') return queue[(index + 1) % queue.length];
  heard.add(current);
  let choices = queue.filter(item => !heard.has(item.bvid));
  if (!choices.length) {
    heard.clear();
    choices = queue.filter(item => item.bvid !== current);
  }
  return choices[Math.floor(Math.random() * choices.length)] || queue[0];
}
