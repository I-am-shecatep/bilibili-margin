/**
 * Generic hover tooltip: declarative mounting via data-tip / data-kbd, automatically takes over native title attributes to avoid double tips,
 * clamps to the viewport at the edges, and flips above when it doesn't fit below; enabled by header.ts for the top bar and other regions,
 * and uninstalled with margin:page-dispose.
 */
import { h } from '../dom';

/**
 * 21st「Tooltip」(wensity, id 31328, Base UI) 的原生移植：
 * - 悬停 400ms 后出现，离开立即消失；一个出现过后 600ms 内移到相邻控件直接出现（Provider timeout）
 * - 进场 150ms 透明度 + scale .96→1，退场 100ms；减少动态时不缩放
 * - shortcut 变体：文字后面跟键位小标（kbd）
 * - 智能定位：默认在下方，贴边时左右收进视口（collisionPadding 8）
 * 用法：给元素加 data-tip="说明"，可选 data-kbd="Ctrl K"。原有 title 会被接管成 data-tip，避免浏览器原生提示叠在一起。
 */
export function attachTooltips(root: HTMLElement, host: ParentNode = root): () => void {
  const tip = h('div', { class: 'tt', role: 'tooltip', 'aria-hidden': 'true' });
  host.append(tip);
  let timer = 0, closedAt = 0, cur: HTMLElement | null = null;
  const ac = new AbortController();
  const { signal } = ac;

  const adopt = (el: Element) => {
    const t = el.getAttribute('title');
    if (t) { el.setAttribute('data-tip', t); el.removeAttribute('title'); }
  };
  root.querySelectorAll('[title]').forEach(adopt);
  const mo = new MutationObserver((ms) => ms.forEach((m) => {
    if (m.type === 'attributes') adopt(m.target as Element);
    else m.addedNodes.forEach((n) => { if (n instanceof Element) { adopt(n); n.querySelectorAll('[title]').forEach(adopt); } });
  }));
  mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });

  const hide = () => {
    clearTimeout(timer);
    if (tip.hasAttribute('data-open')) closedAt = performance.now();
    tip.removeAttribute('data-open');
    tip.removeAttribute('data-instant');
    tip.removeAttribute('data-flip');
    cur = null;
  };
  const show = (el: HTMLElement, instant = false) => {
    if (!el.isConnected) { hide(); return; }
    const text = el.dataset.tip;
    if (!text) return;
    // 已经展开显示文字或弹出面板的触发器不再叠提示
    if (el.matches('[data-selected], [aria-expanded="true"]')) return;
    const kbd = el.dataset.kbd;
    tip.replaceChildren(h('span', {}, text), ...(kbd ? [h('span', { class: 'tt-kbd' }, ...kbd.split(' ').map((k) => h('kbd', {}, k)))] : []));
    tip.toggleAttribute('data-instant', instant);
    tip.setAttribute('data-open', '');
    const r = el.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
    const x = Math.max(8, Math.min(innerWidth - tw - 8, r.left + r.width / 2 - tw / 2));
    const flip = r.bottom + 8 + th > innerHeight - 8 && r.top - 8 - th >= 8;
    const top = flip ? r.top - th - 8 : r.bottom + 8;
    tip.toggleAttribute('data-flip', flip);
    tip.style.left = `${x}px`;
    tip.style.top = `${top}px`;
    tip.style.setProperty('--ox', `${r.left + r.width / 2 - x}px`);
  };

  root.addEventListener('pointerover', (e) => {
    if ((e as PointerEvent).pointerType === 'touch') return;
    const el = (e.target as Element).closest<HTMLElement>('[data-tip]');
    if (el === cur) return;
    if (!el || !root.contains(el) || el.matches('[data-selected], [aria-expanded="true"]')) { hide(); return; }
    clearTimeout(timer);
    const warm = tip.hasAttribute('data-open') || performance.now() - closedAt < 450;
    tip.removeAttribute('data-open');
    cur = el;
    if (warm) show(el, true); else timer = window.setTimeout(() => show(el, false), 400);
  }, { signal });
  root.addEventListener('pointerleave', hide, { signal });
  root.addEventListener('pointerdown', hide, { capture: true, signal });
  root.addEventListener('focusin', (e) => {
    const el = (e.target as Element).closest<HTMLElement>('[data-tip]');
    if (el && el.matches(':focus-visible')) { cur = el; show(el, false); }
  }, { signal });
  root.addEventListener('focusout', hide, { signal });
  addEventListener('scroll', hide, { capture: true, passive: true, signal });
  addEventListener('blur', hide, { signal });
  const dispose = () => { hide(); ac.abort(); mo.disconnect(); tip.remove(); };
  addEventListener('margin:page-dispose', dispose, { once: true, signal });
  return dispose;
}
