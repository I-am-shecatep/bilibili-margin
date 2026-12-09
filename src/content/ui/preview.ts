/**
 * Hover preview for video card covers: after 0.5s of hovering, plays a muted low-resolution loop with a thin progress bar syncing at the bottom;
 * stops when the card is filtered out, the page is hidden, or a modal layer opens; attached by app.ts / shell.ts / feedpage.ts to card grids and the favorites drawer.
 */
import { cidOf, invalidatePreview, previewUrl } from '../api/play';
import { cardData } from './card';
import { h } from '../dom';

/** 封面悬停 0.5 秒后静音播放低清预览，进度细线在底部 */
export function attachPreview(container: HTMLElement, enabled: () => boolean): () => void {
  let timer = 0;
  let generation = 0;
  let hovered: HTMLElement | null = null;
  const bindings = new AbortController();
  let activeEvents: AbortController | undefined;
  let active: { cover: HTMLElement; video: HTMLVideoElement; bar: HTMLElement } | null = null;

  const stop = () => {
    activeEvents?.abort();
    clearTimeout(timer);
    generation++;
    hovered = null;
    if (!active) return;
    const { cover, video, bar } = active;
    active = null;
    cover.classList.remove('playing');
    video.pause();
    setTimeout(() => { video.removeAttribute('src'); video.load(); video.remove(); bar.remove(); }, 250);
  };
  const dispose = () => { bindings.abort(); stop(); };
  document.addEventListener('margin:page-dispose', dispose, { signal: bindings.signal });
  addEventListener('pagehide', e => { if (e.persisted) stop(); else dispose(); }, { signal: bindings.signal });
  container.addEventListener('mouseover', (e) => {
    if ((e.target as Element).closest?.('.card-play, .card-later, .card-more')) { stop(); return; }
    const cover = (e.target as Element).closest?.('.cover, .dy-vcover[data-bvid]') as HTMLElement | null;
    if (!cover || cover === hovered || !enabled() || document.hidden) return;
    const card = cover.closest('.card, .dy');
    const v = card && cardData.get(card);
    // 动态卡的视频封面没有 cardData，从链接里取 BV 号（#2）
    const bvid = v?.bvid ?? cover.getAttribute('data-bvid') ?? '';
    if (!bvid) return;
    stop();
    hovered = cover;
    activeEvents = new AbortController();
    const { signal } = activeEvents;
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); }, { signal });
    document.addEventListener('margin:modal-open', stop, { signal });
    if (card instanceof Element) {
      const mo = new MutationObserver(() => { if (!card.isConnected || card.hasAttribute('data-margin-filtered')) stop(); });
      mo.observe(card, { attributes: true, attributeFilter: ['data-margin-filtered'] });
      signal.addEventListener('abort', () => mo.disconnect(), { once: true });
    }
    const current = generation;
    timer = window.setTimeout(async () => {
      if (current !== generation || !enabled() || document.hidden || !cover.isConnected || (card instanceof Element && card.hasAttribute('data-margin-filtered'))) return;
      const cid = v?.cid || await cidOf(bvid);
      if (!cid || current !== generation || !enabled() || document.hidden || !cover.isConnected) return;
      const url = await previewUrl(bvid, cid);
      if (!url || current !== generation || !enabled() || !cover.isConnected || document.hidden) return;
      const video = h('video', { muted: true, playsinline: true, loop: true, preload: 'auto', class: 'pv' }) as HTMLVideoElement;
      video.muted = true;
      const bar = h('span', { class: 'pv-bar' });
      video.addEventListener('timeupdate', () => {
        if (!cover.isConnected || document.hidden || (card instanceof Element && card.hasAttribute('data-margin-filtered'))) { stop(); return; }
        if (video.duration) bar.style.transform = `scaleX(${video.currentTime / video.duration})`;
      }, { signal });
      video.addEventListener('playing', () => cover.classList.add('playing'), { once: true, signal });
      video.addEventListener('error', () => { invalidatePreview(bvid, cid); if (active?.video === video) stop(); }, { once: true, signal });
      video.src = url;
      cover.append(video, bar);
      active = { cover, video, bar };
      video.play().catch(() => { if (active?.video === video) stop(); });
    }, 500);
  }, { signal: bindings.signal });
  container.addEventListener('mouseout', (e) => {
    const cover = (e.target as Element).closest?.('.cover, .dy-vcover[data-bvid]');
    if (!cover) return;
    const to = e.relatedTarget as Node | null;
    if (to && cover.contains(to)) return;
    if (cover === hovered) stop();
  }, { signal: bindings.signal });
  return stop;
}
