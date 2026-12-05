import { uiReducedMotion } from '../motion';

export interface TabsIndicator {
  sync(animate?: boolean): void;
  dispose(): void;
}

const EASE_OUT = 'cubic-bezier(0.22, 1, 0.36, 1)';
const flipAnims = new WeakMap<Element, Animation>();

function runFlip(el: HTMLElement, keyframes: Keyframe[], duration: number, origin?: string): void {
  flipAnims.get(el)?.cancel();
  if (origin) el.style.transformOrigin = origin;
  if (typeof el.animate !== 'function') return;
  const anim = el.animate(keyframes, { duration, easing: EASE_OUT });
  flipAnims.set(el, anim);
  const clear = () => {
    if (flipAnims.get(el) === anim) flipAnims.delete(el);
    if (origin) el.style.transformOrigin = '';
  };
  anim.onfinish = clear;
  anim.oncancel = clear;
}

/**
 * 分类标签指示器（非吸顶下划线 ↔ 吸顶液态玻璃滑块胶囊）：
 * - 直接写 .tabs-ind 的 transform / width / height，不在父容器 .tabs 上写 CSS 变量，避免子元素整棵重算样式；
 * - 使用 offsetLeft / offsetTop / offsetWidth / offsetHeight 量取布局位置，不受 FLIP transform 干扰；
 * - 首次定位静默落位，下一帧再开启过渡，避免首屏从 (0, 0) 飞入。
 */
export function attachTabsIndicator(tabs: HTMLElement): TabsIndicator {
  const ind = document.createElement('span');
  ind.className = 'tabs-ind';
  ind.setAttribute('aria-hidden', 'true');
  tabs.prepend(ind);

  let disposed = false;
  let raf = 0;
  let armRaf = 0;
  let ready = false;
  let lastKey = '';

  const measure = (animate: boolean) => {
    if (disposed) return;
    const active = tabs.querySelector<HTMLElement>(':scope > .tab[aria-selected="true"]');
    if (!active) {
      lastKey = '';
      ind.style.opacity = '0';
      return;
    }
    const w = active.offsetWidth;
    const hVal = active.offsetHeight;
    if (w <= 0 || hVal <= 0) return;
    const stuck = !!tabs.closest('.bar.stuck');
    const x = active.offsetLeft;
    const y = stuck ? active.offsetTop : active.offsetTop + hVal - 2;
    const ih = stuck ? hVal : 2;
    const key = `${x}:${y}:${w}:${ih}`;
    if (ready && key === lastKey) return;
    lastKey = key;

    if (!animate || !ready || uiReducedMotion()) {
      delete tabs.dataset.indAnim;
    }
    ind.style.opacity = '';
    ind.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    ind.style.width = `${w}px`;
    ind.style.height = `${ih}px`;

    if (!ready) {
      ready = true;
      tabs.dataset.ind = 'ready';
    }
    if (!uiReducedMotion() && tabs.dataset.indAnim !== 'on') {
      cancelAnimationFrame(armRaf);
      armRaf = requestAnimationFrame(() => {
        armRaf = 0;
        if (!disposed && !uiReducedMotion()) tabs.dataset.indAnim = 'on';
      });
    }
  };

  const sync = (animate = true) => {
    if (disposed) return;
    cancelAnimationFrame(raf);
    if (animate) {
      measure(true);
      return;
    }
    raf = requestAnimationFrame(() => {
      raf = 0;
      measure(false);
    });
  };

  const mo = new MutationObserver(() => measure(true));
  mo.observe(tabs, { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });

  const ro = new ResizeObserver(() => sync(false));
  ro.observe(tabs);
  document.fonts?.ready.then(() => { if (!disposed) sync(false); });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    cancelAnimationFrame(armRaf);
    mo.disconnect();
    ro.disconnect();
    ind.remove();
    tabs.querySelector(':scope > .tabs-ghost')?.remove();
    delete tabs.dataset.ind;
    delete tabs.dataset.indAnim;
  };
  document.addEventListener('margin:page-dispose', dispose, { once: true });
  sync(false);
  return { sync, dispose };
}

function tabMetrics(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const pl = parseFloat(cs.paddingLeft) || 0;
  const pr = parseFloat(cs.paddingRight) || 0;
  const pt = parseFloat(cs.paddingTop) || 0;
  const pb = parseFloat(cs.paddingBottom) || 0;
  const sx = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1;
  const sy = el.offsetHeight > 0 ? rect.height / el.offsetHeight : 1;
  const fs = parseFloat(cs.fontSize) || 16;
  return {
    rect,
    fs,
    visualFs: fs * sx,
    cx: rect.left + rect.width / 2 + ((pl - pr) / 2) * sx,
    cy: rect.top + rect.height / 2 + ((pt - pb) / 2) * sy,
    originX: rect.width / 2 + (pl - pr) / 2,
    originY: rect.height / 2 + (pt - pb) / 2,
  };
}

/**
 * 分类栏 非吸顶（编辑部大字 + 下划线）↔ 吸顶（液态玻璃浮窗胶囊）平滑 FLIP 过渡：
 * - 先在当前视觉态读 First（按真实文字中心对齐，兼容 padding 变化与中途反向打断）；
 * - 同步切换 .stuck 后读 Last，用纯 GPU transform（WAAPI）驱动胶囊壳、各标签文字与右侧操作区平滑过渡，
 *   不直接动画 font-size，避免中文字形逐帧重栅格化抖动。
 */
export function setBarStuck(bar: HTMLElement, stuck: boolean, indicator?: TabsIndicator): void {
  if (bar.classList.contains('stuck') === stuck) return;
  const app = bar.closest('.app');
  const still = uiReducedMotion() || !!app?.matches('.margin-reduce, .margin-ui-still');
  if (still) {
    bar.classList.toggle('stuck', stuck);
    indicator?.sync(false);
    return;
  }

  const tabs = bar.querySelector<HTMLElement>('.tabs');
  const tabEls = tabs ? [...tabs.querySelectorAll<HTMLElement>(':scope > .tab')] : [];
  const acts = bar.querySelector<HTMLElement>('.bar-acts, .sp-tools');
  const eyebrow = bar.querySelector<HTMLElement>('.eyebrow');

  const firstTabs = tabs?.getBoundingClientRect();
  const firstTabsCss = tabs && !stuck ? getComputedStyle(tabs) : null;
  const firstTabsBg = firstTabsCss?.backgroundColor ?? '';
  const firstTabsShadow = firstTabsCss?.boxShadow ?? '';
  const firstTabBoxes = tabEls.map((el) => ({ el, m: tabMetrics(el) }));
  const firstActs = acts?.getBoundingClientRect();

  // 先取消旧动画（已在取消前读到当前视觉位置），再切目标类
  if (tabs) {
    flipAnims.get(tabs)?.cancel();
    tabs.querySelector(':scope > .tabs-ghost')?.remove();
  }
  for (const t of tabEls) flipAnims.get(t)?.cancel();
  if (acts) flipAnims.get(acts)?.cancel();
  if (eyebrow) flipAnims.get(eyebrow)?.cancel();

  bar.classList.toggle('stuck', stuck);
  indicator?.sync(true);

  const lastTabs = tabs?.getBoundingClientRect();
  const lastActs = acts?.getBoundingClientRect();

  if (tabs && firstTabs && lastTabs && lastTabs.width > 0 && lastTabs.height > 0) {
    const dy = firstTabs.top - lastTabs.top;
    const dx = firstTabs.left - lastTabs.left;
    const clampedDy = Math.max(-48, Math.min(48, dy));
    const targetBg = stuck ? getComputedStyle(tabs).backgroundColor : '';
    const hasTint = !!targetBg && targetBg !== 'rgba(0, 0, 0, 0)' && targetBg !== 'transparent';
    if (Math.abs(dx) > 0.5 || Math.abs(clampedDy) > 0.5 || hasTint) {
      const from: Keyframe = { transform: `translate3d(${dx}px, ${clampedDy}px, 0)` };
      const to: Keyframe = { transform: 'translate3d(0, 0, 0)' };
      if (hasTint) {
        from.backgroundColor = `color-mix(in srgb, ${targetBg} 24%, transparent)`;
        to.backgroundColor = targetBg;
      }
      runFlip(tabs, [from, to], 340);
    }

    // 退回非吸顶时 .tabs 立即恢复透明底，用短时 GPU 残影柔和消散外层玻璃胶囊
    if (!stuck && firstTabsBg && firstTabsBg !== 'rgba(0, 0, 0, 0)' && firstTabsBg !== 'transparent' && typeof tabs.animate === 'function') {
      const ghost = document.createElement('span');
      ghost.className = 'tabs-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.width = `${Math.min(firstTabs.width, lastTabs.width)}px`;
      ghost.style.height = `${firstTabs.height}px`;
      ghost.style.top = `${Math.round((lastTabs.height - firstTabs.height) / 2)}px`;
      ghost.style.backgroundColor = firstTabsBg;
      if (firstTabsShadow && firstTabsShadow !== 'none') ghost.style.boxShadow = firstTabsShadow;
      tabs.prepend(ghost);
      const anim = ghost.animate([
        { opacity: 1, transform: 'scale(1)' },
        { opacity: 0, transform: 'scale(1.02)' },
      ], { duration: 220, easing: EASE_OUT });
      const drop = () => ghost.remove();
      anim.onfinish = drop;
      anim.oncancel = drop;
    }

    for (const item of firstTabBoxes) {
      const last = tabMetrics(item.el);
      if (!last.rect.width || !last.rect.height || !item.m.rect.width) continue;
      const relX = (item.m.cx - firstTabs.left) - (last.cx - lastTabs.left);
      const relY = (item.m.cy - firstTabs.top) - (last.cy - lastTabs.top);
      const scale = Math.max(0.66, Math.min(1.5, item.m.visualFs / last.fs));
      if (Math.abs(relX) > 0.5 || Math.abs(relY) > 0.5 || Math.abs(scale - 1) > 0.02) {
        runFlip(item.el, [
          { transform: `translate3d(${relX}px, ${relY}px, 0) scale(${scale})` },
          { transform: 'translate3d(0, 0, 0) scale(1)' },
        ], 340, `${last.originX.toFixed(1)}px ${last.originY.toFixed(1)}px`);
      }
    }
  }

  if (acts && firstActs && lastActs && lastActs.width > 0) {
    const dx = firstActs.left - lastActs.left;
    const dy = Math.max(-48, Math.min(48, firstActs.top - lastActs.top));
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      runFlip(acts, [
        { transform: `translate3d(${dx}px, ${dy}px, 0)` },
        { transform: 'translate3d(0, 0, 0)' },
      ], 340);
    }
  }

  if (eyebrow && !stuck) {
    runFlip(eyebrow, [
      { opacity: 0, transform: 'translate3d(0, -8px, 0)' },
      { opacity: 1, transform: 'translate3d(0, 0, 0)' },
    ], 280);
  }
}
