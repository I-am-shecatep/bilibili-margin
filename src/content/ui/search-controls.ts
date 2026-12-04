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

/** Decorate native controls in place; framework-owned nodes and handlers stay untouched. */
export function mountSearchControls(): () => void {
  const filters = glassFilters(); document.documentElement.append(filters);
  const groups = new Map<HTMLElement, () => void>();
  const tracks = new Set<HTMLElement>();
  let zeroBadges = new Set<Element>();
  let frame = 0;
  const align = () => {
    frame = 0;
    const current = new Set([...document.querySelectorAll('.search-tabs .vui_tabs--nav-num')]
      .filter(badge => badge.textContent?.trim() === '0'));
    for (const badge of zeroBadges) if (!current.has(badge)) badge.removeAttribute('data-margin-zero');
    for (const badge of current) if (!zeroBadges.has(badge)) badge.setAttribute('data-margin-zero', '');
    zeroBadges = current;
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
    const releaseGlass = search ? attachSearchLens(el, filters) : attachGlass(el, filters, { profile: 'gradient', blur: 1, strength: .4, sat: '130%' });
    const state = el.matches('.vui_tabs--nav, .search-condition-row') ? new MutationObserver(schedule) : null;
    if (state) {
      tracks.add(el);
      state.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
      sizes.observe(el);
      schedule();
    }
    groups.set(el, () => {
      releaseGlass(); el.removeAttribute('data-margin-search-controls');
      if (state) {
        state.disconnect(); sizes.unobserve(el); tracks.delete(el);
        for (const key of ['x', 'y', 'w', 'h']) el.style.removeProperty(`--ms-${key}`);
      }
    });
  };
  document.querySelectorAll<HTMLElement>(SELECTOR).forEach(bind);
  const additions = new MutationObserver(records => {
    for (const [el, release] of groups) if (!el.isConnected) { release(); groups.delete(el); schedule(); }
    for (const r of records) for (const node of r.addedNodes) if (node instanceof HTMLElement) {
      if (node.matches(SELECTOR)) bind(node);
      node.querySelectorAll<HTMLElement>(SELECTOR).forEach(bind);
    }
  });
  additions.observe(document.documentElement, { childList: true, subtree: true });
  return () => {
    additions.disconnect(); sizes.disconnect(); cancelAnimationFrame(frame);
    for (const badge of zeroBadges) badge.removeAttribute('data-margin-zero');
    zeroBadges.clear();
    for (const release of groups.values()) release(); groups.clear(); filters.remove();
  };
}
