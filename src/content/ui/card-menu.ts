/**
 * Right-click context menu and "More" button menu for video cards: play in current window, open in new tab,
 * Watch Later, copy link / BV id, uploader space, plus optional negative feedback items ("Not interested / Don't show this uploader").
 */
import { addWatchLater } from '../api/search';
import type { Video } from '../api/feed';
import { cardData } from './card';
import type { ContextMenu, MenuEntry } from './context-menu';
import { toast } from './controls';
import { ICONS } from '../dom';
import { openBili } from '../navigation';
import { openVideoModal } from './video-modal';
import { PLAY_HERE, playTargets } from './card-play';
import { installRightDragGuard, isGestureContextMenu } from './gesture-guard';

/** 视频卡片右键菜单：新标签打开、稍后再看、复制链接 / BV 号、UP 主空间、屏蔽 UP */
export function bindCardMenu(container: HTMLElement, cm: ContextMenu, toastRoot: () => HTMLElement, opts: { onBlock?: (v: Video) => void; onLater?: () => void; onDislike?: (v: Video, card: HTMLElement) => void } = {}): void {
  installRightDragGuard();
  function open(e: MouseEvent): void {
    if (e.defaultPrevented) return;
    if (e.type === 'contextmenu' && isGestureContextMenu(e)) return;
    const trigger = (e.target as Element).closest<HTMLElement>('.card-more');
    if (e.type === 'click' ? !trigger : e.shiftKey) return;
    const card = (e.target as Element).closest<HTMLElement>('.card, .dy-media, .hi-media');
    if (!card) return;
    const v = cardData.get(card);
    const play = card.querySelector<HTMLButtonElement>('.card-play');
    const opener = (e.target as Element).closest<HTMLElement>('a,button') ?? play ?? card.querySelector<HTMLElement>('a.cover');
    if (!v) {
      const target = play && playTargets.get(play);
      if (!target || e.type !== 'contextmenu') return;
      e.preventDefault();
      cm.show(e.clientX, e.clientY, [{ label: PLAY_HERE, icon: ICONS.play, run: () => { openVideoModal(target, opener); } }], opener ?? undefined);
      return;
    }
    e.preventDefault();
    const url = `https://www.bilibili.com/video/${v.bvid}`;
    const copy = (text: string, msg: string) => navigator.clipboard.writeText(text).then(() => toast(toastRoot(), msg), () => toast(toastRoot(), '复制失败'));
    const items: MenuEntry[] = [
      { label: PLAY_HERE, icon: ICONS.play, run: () => { openVideoModal(v, opener); } },
      { label: '新标签页打开', icon: ICONS.arrow, shortcut: '↵', run: async () => {
        try {
          const result = await chrome.runtime.sendMessage({ margin: 'open-video-tab', bvid: v.bvid });
          if (result?.ok) return;
        } catch { /* 扩展重载后，旧页面的消息通道可能已失效 */ }
        toast(toastRoot(), '打开视频失败');
      } },
      { label: '稍后再看', icon: ICONS.later, run: async () => { const r = await addWatchLater(v.bvid).catch(() => ({ ok: false, msg: '没加上，稍后再试' })); toast(toastRoot(), r.msg, r.ok && opts.onLater ? { label: '查看', run: opts.onLater } : undefined); } },
      'separator',
      { label: '复制链接', icon: ICONS.link, run: () => copy(url, '链接已复制') },
      { label: '复制 BV 号', icon: ICONS.copy, run: () => copy(v.bvid, `${v.bvid} 已复制`) },
      { label: `打开「${v.author}」的空间`, icon: ICONS.user, run: () => openBili(`https://space.bilibili.com/${v.mid}`) },
    ];
    const neg: MenuEntry[] = [];
    if (opts.onDislike && v.trackId) neg.push({ label: '不感兴趣', icon: ICONS.close, run: () => opts.onDislike!(v, card as HTMLElement) });
    if (opts.onBlock) neg.push({ label: `不看「${v.author}」`, icon: ICONS.block, danger: true, run: () => opts.onBlock!(v) });
    if (e.type === 'click' && trigger) {
      const rect = trigger.getBoundingClientRect();
      cm.show(rect.left, rect.bottom + 4, neg, trigger);
      return;
    }
    if (neg.length) items.push('separator', ...neg);
    cm.show(e.clientX, e.clientY, items, opener ?? undefined);
  }
  container.addEventListener('contextmenu', open);
  container.addEventListener('click', open);
}
