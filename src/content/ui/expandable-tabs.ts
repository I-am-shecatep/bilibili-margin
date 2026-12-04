import { h, icon } from '../dom';
import { koraSpring } from '../../shared/glass';
import { uiReducedMotion as reducedMotion } from '../motion';

export interface TabSpec {
  title: string;
  icon: string;
  /** 有 href 时渲染为新标签页打开的链接 */
  href?: string;
  run?: () => void;
  /** 用来挂未读角标 */
  id?: string;
}
export type TabItem = TabSpec | 'separator';

export interface ExpandableTabs {
  el: HTMLElement;
  thumb: HTMLElement;
  buttons: HTMLElement[];
  select(i: number | null): void;
  place(): void;
  setHover(on: boolean): void;
  /** 角标：0 隐藏；数字超过 99 显示 99+；dot=true 只显示小圆点 */
  badge(id: string, n: number, dot?: boolean): void;
}

/**
 * 21st「Expandable Tabs」+ Kora 液态水滴滑块（z=0.53, wn=11.1 闭式阻尼弹簧 + 速度拉伸 + 卫星滴分裂回收）：
 * - 静止态严格 0 rAF，仅在水滴跳跃的 ~220ms 窗口内驱动，落定立即停帧并精确对齐目标像素。
 * - 布局重排 / ResizeObserver / 减少动画 / 平面模式直接瞬移对齐。
 */
export function createExpandableTabs(items: TabItem[], onChange?: (i: number | null) => void): ExpandableTabs {
  const el = h('nav', { class: 'et', 'aria-label': '快捷入口' });
  const thumb = h('span', { class: 'et-thumb', 'aria-hidden': 'true' });
  const sat = h('span', { class: 'et-sat', 'aria-hidden': 'true' });
  el.append(thumb, sat);
  const buttons: HTMLElement[] = [];
  const byId = new Map<string, HTMLElement>();
  let selected: number | null = null;
  let hoverT = 0;
  let hoverOn = true;
  // 预览不等于选中：鼠标离开恢复键盘焦点，焦点离开恢复点选项。
  let hover: number | null = null, focused: number | null = null;

  // Kora 水滴物理状态（静止时 raf === 0）
  let raf = 0;
  let animStart = 0;
  let lastTick = 0;
  let hasPos = false;
  let fromX = 0, fromW = 0;
  let curX = 0, curW = 0;
  let targetX = 0, targetW = 0, targetY = 0, targetH = 0;
  let satX = 0, satRad = 0, satAge = 0;

  const stopSpring = () => {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    sat.removeAttribute('data-on');
    satRad = 0;
    thumb.removeAttribute('data-spring');
  };

  const snapThumb = (x: number, y: number, w: number, hPx: number) => {
    stopSpring();
    curX = targetX = x;
    curW = targetW = w;
    targetY = y;
    targetH = hPx;
    hasPos = true;
    thumb.style.translate = `${x}px 0`;
    thumb.style.width = `${w}px`;
    thumb.style.top = `${y}px`;
    thumb.style.height = `${hPx}px`;
    thumb.setAttribute('data-on', '');
  };

  const canSpring = () => {
    if (reducedMotion()) return false;
    const app = el.closest<HTMLElement>('.app');
    if (app?.classList.contains('margin-ui-still')) return false;
    const mode = document.documentElement.dataset.marginGlass;
    return mode === 'liquid' || mode === 'soft';
  };

  const runSpring = (now: number) => {
    raf = 0;
    const dt = Math.min(0.05, Math.max(0.001, (now - lastTick) / 1000));
    lastTick = now;
    // 将 Kora z=0.53, wn=11.1 的 1.25s 曲线时间缩放至 ~208ms 利落 UI 手感
    const elapsedSec = (now - animStart) / 1000;
    const tCurve = elapsedSec * 6.0;
    const p = koraSpring(tCurve);
    const prevX = curX;
    curX = fromX + (targetX - fromX) * p;
    curW = fromW + (targetW - fromW) * p;
    const vel = (curX - prevX) / dt;
    const stretch = Math.min(26, Math.abs(vel) * 0.028);
    const drawW = curW + stretch;
    const drawX = curX - stretch * 0.5;

    thumb.style.translate = `${drawX.toFixed(2)}px 0`;
    thumb.style.width = `${drawW.toFixed(2)}px`;

    // 卫星滴分裂回收（Kora: satRad = 12 * exp(-age*4.2)，追赶率 1 - exp(-dt*11)）
    if (satRad > 0.6) {
      satAge += dt * 3.8;
      satX += (curX + curW * 0.5 - satX) * (1 - Math.exp(-dt * 18));
      satRad = 12 * Math.exp(-satAge * 4.2);
      if (satRad > 0.6) {
        const d = satRad * 2;
        sat.style.width = `${d.toFixed(1)}px`;
        sat.style.height = `${d.toFixed(1)}px`;
        sat.style.top = `${(targetY + targetH * 0.5 - satRad).toFixed(1)}px`;
        sat.style.translate = `${(satX - satRad).toFixed(1)}px 0`;
        sat.setAttribute('data-on', '');
      } else {
        sat.removeAttribute('data-on');
      }
    }

    if (tCurve >= 1.25 && satRad <= 0.6) {
      snapThumb(targetX, targetY, targetW, targetH);
      return;
    }
    raf = requestAnimationFrame(runSpring);
  };

  const place = (animate = false) => {
    const i = hover ?? focused ?? selected;
    const b = i === null ? null : buttons[i];
    const nw = b?.offsetWidth ?? 0;
    if (!b || (!nw && !b.getClientRects().length)) {
      stopSpring();
      hasPos = false;
      thumb.removeAttribute('data-on');
      return;
    }
    const nx = b.offsetLeft, ny = b.offsetTop, nh = b.offsetHeight;
    if (!animate || !hasPos || !canSpring() || Math.abs(nx - curX) < 1) {
      snapThumb(nx, ny, nw, nh);
      return;
    }
    fromX = curX;
    fromW = curW;
    targetX = nx;
    targetW = nw;
    targetY = ny;
    targetH = nh;
    thumb.style.top = `${ny}px`;
    thumb.style.height = `${nh}px`;
    animStart = lastTick = performance.now();
    // 跨度 > 65px 时在起点生成卫星滴追回融合
    if (Math.abs(nx - fromX) > 65) {
      satX = fromX + fromW * 0.5;
      satRad = 12;
      satAge = 0;
    } else {
      satRad = 0;
      sat.removeAttribute('data-on');
    }
    thumb.setAttribute('data-spring', '');
    if (!raf) raf = requestAnimationFrame(runSpring);
  };

  const select = (i: number | null) => {
    if (i === selected) return;
    selected = i;
    buttons.forEach((b, j) => b.toggleAttribute('data-selected', j === i));
    place(true);
    onChange?.(i);
  };

  for (const it of items) {
    if (it === 'separator') { el.append(h('div', { class: 'et-sep', 'aria-hidden': 'true' })); continue; }
    const idx = buttons.length;
    const label = h('span', {}, it.title);
    const b = it.href
      ? h('a', { class: 'act et-btn', href: it.href, target: '_blank', rel: 'noopener', 'aria-label': it.title, title: it.title }, icon(it.icon), label)
      : h('button', { class: 'act et-btn', type: 'button', 'aria-label': it.title, title: it.title }, icon(it.icon), label);
    b.addEventListener('click', () => { clearTimeout(hoverT); hover = null; if (selected === idx) place(false); else select(idx); it.run?.(); });
    b.addEventListener('focus', () => {
      if (!b.matches(':focus-visible')) return;
      clearTimeout(hoverT); hover = null; focused = idx; place(true);
    });
    b.addEventListener('blur', () => { if (focused === idx) { focused = null; place(true); } });
    b.addEventListener('pointerenter', (e) => {
      if ((e as PointerEvent).pointerType === 'touch' || !hoverOn) return;
      clearTimeout(hoverT);
      hover = idx;
      place(true);
    });
    if (it.id) byId.set(it.id, b);
    buttons.push(b);
    el.append(b);
  }

  el.addEventListener('pointerleave', () => {
    clearTimeout(hoverT);
    hoverT = window.setTimeout(() => {
      hover = null;
      place(true);
    }, 120);
  });

  // useOnClickOutside：shadow DOM 里要看 composedPath
  const outside = (e: PointerEvent) => { if (selected !== null && !e.composedPath().includes(el)) select(null); };
  addEventListener('pointerdown', outside, true);
  const sizes = new ResizeObserver(() => place(false));
  sizes.observe(el);
  document.addEventListener('margin:page-dispose', () => {
    removeEventListener('pointerdown', outside, true);
    sizes.disconnect();
    clearTimeout(hoverT);
    stopSpring();
  }, { once: true });

  const badge = (id: string, n: number, dot = false) => {
    const b = byId.get(id);
    if (!b) return;
    let m = b.querySelector<HTMLElement>('.et-badge');
    if (n <= 0) { m?.remove(); b.setAttribute('aria-label', b.querySelector('span')?.textContent ?? ''); return; }
    if (!m) { m = h('i', { class: 'et-badge', 'aria-hidden': 'true' }); b.append(m); }
    m.toggleAttribute('data-dot', dot);
    m.textContent = dot ? '' : n > 99 ? '99+' : String(n);
    b.setAttribute('aria-label', `${b.querySelector('span')?.textContent ?? ''}（${n > 99 ? '99+' : n} 条新）`);
  };

  return { el, thumb, buttons, select, badge, place: () => place(false), setHover(on) { hoverOn = on; } };
}
