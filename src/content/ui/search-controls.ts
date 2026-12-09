/**
 * In-place decoration of the search page's native controls: attaches Kora glass backplates to the Vue-managed search input, tab bar, and filter row,
 * and manages sliding-row highlight and bottom-bar keyboard hints in the suggestion / trending popover without rewriting framework DOM or events;
 * mounted only by watch.ts (kind=search).
 */
import { attachGlass, glassFilters } from './liquid-glass';

const SELECTOR = '.search-input-wrap, .search-tabs .vui_tabs--nav, .search-conditions .search-condition-row, .search-conditions .i_button_more';
const searchLens = { profile: 'lens', blur: .5, strength: .6, sat: '130%' } as const;

/** Keep the clear text field's optics when Kora rebuilds its size-dependent map. */
function attachSearchLens(el: HTMLElement, filters: SVGSVGElement): () => void {
  const release = attachGlass(el, filters, searchLens);
  const optics = new MutationObserver(records => {
    const { marginGlass, marginGlassPreset = 'clear' } = document.documentElement.dataset;
    if (marginGlass !== 'liquid' || marginGlassPreset !== 'clear') return;
    const url = /^url\(["']?#([^)"']+)["']?\)/.exec(el.style.backdropFilter);
    if (!url) return;
    const image = records.find(({ target }) => target.parentElement?.id === url[1])?.target;
    if (!(image instanceof SVGFEImageElement)) return;
    const strength = Number(image.getAttribute('height')) * searchLens.strength;
    image.parentElement?.querySelectorAll('feDisplacementMap').forEach((channel, index) => {
      channel.setAttribute('scale', String(strength + (1 - index)));
    });
    el.style.backdropFilter = `${url[0]} blur(${searchLens.blur}px) saturate(${searchLens.sat})`;
  });
  // The map publishes its rounded border-box height on every rebuild or preset change.
  optics.observe(filters, { subtree: true, attributes: true, attributeFilter: ['height'] });
  return () => { optics.disconnect(); release(); };
}

/**
 * 搜索联想 / 历史 / 热搜浮层的独立 Kora 烟熏磨砂玻璃底板与跨行滑动高亮：
 * - 挂在 .search-input-wrap 的同级父容器下（绕过输入框 backdrop-filter 的 Backdrop Root，确保真正模糊后方壁纸与卡片）；
 * - 内部托管 Caliper UI 风格的滑动行高亮（.ms-row-hl）与底栏键盘提示（.ms-panel-foot），完全不侵入 Vue 管理的 .search-panel DOM。
 */
function attachSearchPanelGlass(wrap: HTMLElement): () => void {
  const host = wrap.parentElement;
  if (!host) return () => {};

  const glass = document.createElement('div');
  glass.className = 'ms-panel-glass';
  glass.setAttribute('aria-hidden', 'true');
  glass.dataset.open = 'false';

  const hl = document.createElement('span');
  hl.className = 'ms-row-hl';
  hl.setAttribute('aria-hidden', 'true');

  const foot = document.createElement('div');
  foot.className = 'ms-panel-foot';
  foot.setAttribute('aria-hidden', 'true');
  const footHint = (keys: string[], label: string) => {
    const row = document.createElement('span');
    row.className = 'ms-foot-keys';
    for (const k of keys) {
      const kbd = document.createElement('kbd');
      kbd.textContent = k;
      row.append(kbd);
    }
    const text = document.createElement('span');
    text.textContent = label;
    row.append(text);
    return row;
  };
  foot.append(footHint(['↑', '↓'], '选择'), footHint(['↵'], '搜索'), footHint(['Esc'], '关闭'));

  glass.append(hl, foot);
  let mounted = false;
  let activePanel: HTMLElement | null = null;
  let hoveredItem: HTMLElement | null = null;
  let hlReady = false;
  let raf = 0;
  let disposed = false;

  const ROW_SEL = '.suggest-item, .trending-item';
  const offsetIn = (el: HTMLElement, ancestor: HTMLElement) => {
    let x = 0, y = 0;
    let cur: HTMLElement | null = el;
    while (cur && cur !== ancestor) {
      x += cur.offsetLeft;
      y += cur.offsetTop;
      cur = cur.offsetParent as HTMLElement | null;
    }
    return cur === ancestor ? { x: x + ancestor.clientLeft, y: y + ancestor.clientTop, w: el.offsetWidth, h: el.offsetHeight } : null;
  };
  const ensureMounted = () => {
    if (mounted || !host.isConnected) return;
    host.insertBefore(glass, wrap);
    mounted = true;
  };

  const hideHighlight = () => {
    hl.dataset.on = 'false';
    hlReady = false;
  };

  const placeHighlight = (item: HTMLElement | null, panel: HTMLElement) => {
    if (!item || !item.isConnected || !panel.contains(item)) {
      hideHighlight();
      return;
    }
    const box = offsetIn(item, panel);
    if (!box || box.w < 4 || box.h < 4) {
      hideHighlight();
      return;
    }
    const { x, y, w, h } = box;
    hl.dataset.kind = item.classList.contains('trending-item') ? 'trending' : 'suggest';
    if (!hlReady) {
      hl.dataset.instant = 'true';
      hl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      hl.style.width = `${w}px`;
      hl.style.height = `${h}px`;
      hl.dataset.on = 'true';
      hlReady = true;
      void hl.offsetWidth;
      delete hl.dataset.instant;
      return;
    }
    hl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    hl.style.width = `${w}px`;
    hl.style.height = `${h}px`;
    hl.dataset.on = 'true';
  };

  const sync = () => {
    raf = 0;
    if (disposed) return;
    const panel = wrap.querySelector<HTMLElement>('.search-panel, .search-panel-popover');
    if (panel !== activePanel) {
      if (activePanel) panelRo.unobserve(activePanel);
      activePanel = panel;
      if (panel) panelRo.observe(panel);
      hoveredItem = null;
      hideHighlight();
    }
    if (!panel) {
      glass.dataset.open = 'false';
      wrap.removeAttribute('data-ms-panel-open');
      hideHighlight();
      return;
    }
    const pw = panel.offsetWidth;
    const ph = panel.offsetHeight;
    const visible = pw > 20 && ph > 20 && getComputedStyle(panel).display !== 'none';
    if (!visible) {
      glass.dataset.open = 'false';
      wrap.removeAttribute('data-ms-panel-open');
      hideHighlight();
      return;
    }
    ensureMounted();
    const hr = host.getBoundingClientRect();
    const wr = wrap.getBoundingClientRect();
    const left = Math.round((wr.left - hr.left + wrap.clientLeft + panel.offsetLeft) * 10) / 10;
    const top = Math.round((wr.top - hr.top + wrap.clientTop + panel.offsetTop) * 10) / 10;
    glass.style.left = `${left}px`;
    glass.style.top = `${top}px`;
    glass.style.width = `${pw}px`;
    glass.style.height = `${ph}px`;
    if (glass.dataset.open !== 'true') {
      glass.dataset.open = 'true';
      wrap.setAttribute('data-ms-panel-open', 'true');
    }
    const focused = panel.querySelector<HTMLElement>('.suggest-item.is-focus, .trending-item.is-focus, .suggest-item:focus, .trending-item:focus');
    const target = focused || (hoveredItem && panel.contains(hoveredItem) ? hoveredItem : null);
    placeHighlight(target, panel);
  };

  const schedule = () => {
    if (!disposed && !raf) raf = requestAnimationFrame(sync);
  };

  const onPointerOver = (e: Event) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const row = target.closest<HTMLElement>(ROW_SEL);
    if (!row || !activePanel?.contains(row)) return;
    hoveredItem = row;
    placeHighlight(row, activePanel);
  };
  const onPointerLeave = () => {
    hoveredItem = null;
    if (!activePanel) { hideHighlight(); return; }
    const focused = activePanel.querySelector<HTMLElement>('.suggest-item.is-focus, .trending-item.is-focus, .suggest-item:focus, .trending-item:focus');
    placeHighlight(focused, activePanel);
  };
  const onFocusIn = (e: Event) => {
    const target = e.target;
    if (target instanceof HTMLElement && target.matches(ROW_SEL) && activePanel?.contains(target)) {
      placeHighlight(target, activePanel);
    } else {
      schedule();
    }
  };

  const panelRo = new ResizeObserver(schedule);
  panelRo.observe(wrap);
  const mo = new MutationObserver(schedule);
  mo.observe(wrap, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  wrap.addEventListener('pointerover', onPointerOver);
  wrap.addEventListener('pointerleave', onPointerLeave);
  wrap.addEventListener('focusin', onFocusIn);
  wrap.addEventListener('keyup', schedule);
  window.addEventListener('resize', schedule, { passive: true });
  schedule();

  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    panelRo.disconnect();
    mo.disconnect();
    wrap.removeEventListener('pointerover', onPointerOver);
    wrap.removeEventListener('pointerleave', onPointerLeave);
    wrap.removeEventListener('focusin', onFocusIn);
    wrap.removeEventListener('keyup', schedule);
    window.removeEventListener('resize', schedule);
    wrap.removeAttribute('data-ms-panel-open');
    glass.remove();
  };
}

/** Decorate native controls in place; framework-owned nodes and handlers stay untouched. */
export function mountSearchControls(): () => void {
  const filters = glassFilters(); document.documentElement.append(filters);
  const groups = new Map<HTMLElement, () => void>();
  const tracks = new Set<HTMLElement>();
  const conditionObservers = new Map<HTMLElement, MutationObserver>();
  let zeroBadges = new Set<Element>();
  let frame = 0;
  const focusEvents = new AbortController();
  const syncFocus = () => {
    if (focusEvents.signal.aborted) return;
    const active = document.activeElement;
    document.documentElement.classList.toggle('margin-search-focus', !!(active instanceof Element && active.closest('.search-input-wrap')));
  };
  document.addEventListener('focusin', syncFocus, { signal: focusEvents.signal });
  document.addEventListener('focusout', () => queueMicrotask(syncFocus), { signal: focusEvents.signal });
  syncFocus();
  const syncMoreOpen = (cond: HTMLElement) => {
    const more = cond.querySelector<HTMLElement>('.more-conditions');
    const open = !!more && !more.hidden && !(more.getAttribute('style') ?? '').includes('display: none');
    cond.classList.toggle('margin-more-open', open);
  };
  const bindConditions = (cond: HTMLElement) => {
    if (conditionObservers.has(cond)) return;
    const obs = new MutationObserver(() => syncMoreOpen(cond));
    obs.observe(cond, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'style'] });
    conditionObservers.set(cond, obs);
    syncMoreOpen(cond);
  };
  const align = () => {
    frame = 0;
    const current = new Set([...document.querySelectorAll('.search-tabs .vui_tabs--nav-num')]
      .filter(badge => {
        const t = badge.textContent?.trim() ?? '';
        return t === '' || /^0+$/.test(t);
      }));
    for (const badge of zeroBadges) if (!current.has(badge)) badge.removeAttribute('data-margin-zero');
    for (const badge of current) if (!zeroBadges.has(badge)) badge.setAttribute('data-margin-zero', '');
    zeroBadges = current;
    // Read all layout boxes in one batch after zero-badge visibility settles, before mutating CSS variables.
    const positions = [...tracks].map(el => {
      const selected = el.querySelector<HTMLElement>('.vui_tabs--nav-item-active .vui_tabs--nav-link, .vui_button--active');
      const box = el.getBoundingClientRect(), cell = selected?.getBoundingClientRect();
      return {
        el, x: cell ? cell.left - box.left - el.clientLeft + el.scrollLeft : 0,
        y: cell ? cell.top - box.top - el.clientTop + el.scrollTop : 0,
        w: cell?.width ?? 0, h: cell?.height ?? 0,
      };
    });
    for (const p of positions) for (const key of ['x', 'y', 'w', 'h'] as const) p.el.style.setProperty(`--ms-${key}`, `${p[key]}px`);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(align); };
  const sizes = new ResizeObserver(schedule);
  const bind = (el: HTMLElement) => {
    if (groups.has(el)) return;
    el.setAttribute('data-margin-search-controls', '');
    const search = el.matches('.search-input-wrap');
    const releaseGlass = search
      ? attachSearchLens(el, filters)
      : el.matches('.vui_tabs--nav')
        ? attachGlass(el, filters, { profile: 'gradient', blur: 6, strength: .32, sat: '132%' })
        : () => {};
    const releasePanel = search ? attachSearchPanelGlass(el) : null;
    const state = el.matches('.vui_tabs--nav, .search-condition-row') ? new MutationObserver(schedule) : null;
    if (state) {
      tracks.add(el);
      state.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
      sizes.observe(el);
      schedule();
    }
    groups.set(el, () => {
      releasePanel?.();
      releaseGlass(); el.removeAttribute('data-margin-search-controls');
      if (state) {
        state.disconnect(); sizes.unobserve(el); tracks.delete(el);
        for (const key of ['x', 'y', 'w', 'h']) el.style.removeProperty(`--ms-${key}`);
      }
    });
  };
  document.querySelectorAll<HTMLElement>(SELECTOR).forEach(bind);
  document.querySelectorAll<HTMLElement>('.search-conditions').forEach(bindConditions);
  const additions = new MutationObserver(records => {
    for (const [el, release] of groups) if (!el.isConnected) { release(); groups.delete(el); schedule(); }
    for (const [cond, obs] of conditionObservers) if (!cond.isConnected) { obs.disconnect(); conditionObservers.delete(cond); }
    for (const r of records) for (const node of r.addedNodes) if (node instanceof HTMLElement) {
      if (node.matches(SELECTOR)) bind(node);
      if (node.matches('.search-conditions')) bindConditions(node);
      if (node.firstElementChild) {
        node.querySelectorAll<HTMLElement>(SELECTOR).forEach(bind);
        node.querySelectorAll<HTMLElement>('.search-conditions').forEach(bindConditions);
      }
    }
  });
  additions.observe(document.documentElement, { childList: true, subtree: true });
  return () => {
    focusEvents.abort();
    document.documentElement.classList.remove('margin-search-focus');
    for (const [cond, obs] of conditionObservers) { obs.disconnect(); cond.classList.remove('margin-more-open'); }
    conditionObservers.clear();
    additions.disconnect(); sizes.disconnect(); cancelAnimationFrame(frame);
    for (const badge of zeroBadges) badge.removeAttribute('data-margin-zero');
    zeroBadges.clear();
    for (const release of groups.values()) release(); groups.clear(); filters.remove();
  };
}
