/**
 * Image lightbox: dyn / private-message image-set viewer (v0.47.2, replaces opening small images in new tabs since GitHub #8), called by dyn.ts and message.ts;
 * single-instance exclusive, mounts in the host Shadow Root; see the block comment below for keyboard switching and prefetch strategy.
 */
import { h, icon, ICONS, revealInContainer } from '../dom';
import { httpUrl } from '../../shared/url';
import { containModalFocus } from './modal-focus';

/**
 * 图组查看器（v0.47.2，GitHub #8：动态页点小图直接开新标签，不能连续看图组）。
 * 挂在卡片所在的 Shadow Root 里；← → 切换、Esc / 点空白关闭，底部缩略图条，右上角「原图」新标签打开。
 * 背景是实底遮罩，不用 backdrop-filter。
 */
let cur: { close: () => void } | null = null;

const imageSource = (p: string, width: number) => /^https:\/\/[^/]+\.(?:hdslb|biliimg)\.com\/[^?@#]+$/.test(p) && !/\.gif$/i.test(p) ? `${p}@${width}w.webp` : p;

export function openLightbox(sources: string[], start: number, root: Node): void {
  cur?.close();
  const valid = sources.map(p => httpUrl(p));
  const pics = valid.filter((p): p is string => !!p);
  if (!pics.length) return;
  let closed = false;
  let i = Math.min(pics.length - 1, valid.slice(0, Math.max(0, start)).filter(Boolean).length);
  const big = h('img', { class: 'lb-img', alt: '', referrerpolicy: 'no-referrer', decoding: 'async' }) as HTMLImageElement;
  const count = h('span', { class: 'lb-count' });
  const raw = h('a', { class: 'lb-btn lb-raw', target: '_blank', rel: 'noopener' }, '原图');
  const thumbs = pics.length > 1 ? h('div', { class: 'lb-thumbs' }, ...pics.map((p, k) => h('button', { type: 'button', class: 'lb-th', 'aria-label': `第 ${k + 1} 张`, onclick: (e: Event) => { e.stopPropagation(); go(k); } },
    h('img', { src: imageSource(p, 96), alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' })))) : null;
  const prev = h('button', { type: 'button', class: 'lb-nav prev', 'aria-label': '上一张', onclick: (e: Event) => { e.stopPropagation(); go(i - 1); } }, icon(ICONS.back));
  const next = h('button', { type: 'button', class: 'lb-nav next', 'aria-label': '下一张', onclick: (e: Event) => { e.stopPropagation(); go(i + 1); } }, icon(ICONS.chevronRight));
  const shut = h('button', { type: 'button', class: 'lb-btn', 'aria-label': '关闭', onclick: () => close() }, '关闭');
  const el = h('div', { class: 'lb', role: 'dialog', tabindex: '-1', 'aria-modal': 'true', 'aria-label': '查看图片' },
    h('div', { class: 'lb-top' }, count, h('span', { class: 'lb-sp' }), raw, shut),
    h('div', { class: 'lb-stage' }, pics.length > 1 ? prev : null, big, pics.length > 1 ? next : null),
    thumbs);
  // 大图用 B 站图床缩放到 2000 宽以内的 webp，比原图小得多；预取相邻两张
  const src = (p: string) => imageSource(p, 2000);
  const pre = (k: number) => { if (k >= 0 && k < pics.length) { const im = new Image(); im.referrerPolicy = 'no-referrer'; im.src = src(pics[k]); } };
  function go(k: number): void {
    i = (k + pics.length) % pics.length;
    big.src = src(pics[i]);
    raw.setAttribute('href', pics[i]);
    count.textContent = pics.length > 1 ? `${i + 1} / ${pics.length}` : '';
    thumbs?.querySelectorAll('.lb-th').forEach((t, n) => t.toggleAttribute('data-on', n === i));
    revealInContainer(thumbs?.children[i] as HTMLElement | undefined, thumbs, { block: 'nearest', inline: 'center', pad: 4 });
    pre(i + 1); pre(i - 1);
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); go(i - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); go(i + 1); }
  };
  const wheel = (e: WheelEvent) => {
    if (e.ctrlKey) return;
    if (thumbs && e.composedPath().includes(thumbs) && thumbs.scrollWidth > thumbs.clientWidth && Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
  };
  function close(): void {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(frame);
    removeEventListener('keydown', key, true);
    el.removeEventListener('wheel', wheel);
    el.inert = true;
    el.removeAttribute('data-open');
    releaseFocus();
    setTimeout(() => el.remove(), 200);
    cur = null;
  }
  el.addEventListener('click', (e) => { if (e.target === el || (e.target as HTMLElement).classList.contains('lb-stage')) close(); });
  el.addEventListener('wheel', wheel, { passive: false });
  addEventListener('keydown', key, true);
  const host = root instanceof ShadowRoot ? root : document.body;
  (host.querySelector('.app') ?? host).append(el);
  const releaseFocus = containModalFocus(el, el, close, true);
  go(i);
  const frame = requestAnimationFrame(() => { el.setAttribute('data-open', ''); shut.focus({ preventScroll: true }); });
  cur = { close };
}
