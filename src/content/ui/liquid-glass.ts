/**
 * Liquid glass filter engine: DOM + SVG displacement-map implementation of Kora Apple Liquid Glass (zero resident WebGL/rAF);
 * attachGlass / filtersIn are wired by shell, watch, top bar, search box, video modal, music mode, etc.,
 * optical presets and dispersion channel details in the block comment below.
 */
import barMap from '../assets/glass-bar.webp?inline';
import thumbMap from '../assets/glass-thumb.webp?inline';
import { setMarkup } from '../dom';
import { glassPresetOf, koraChromaticScales } from '../../shared/glass';
import { acquireGlassMap, releaseGlassMap } from './glass-map-cache';
import { addDynamicGlassFilter } from './dynamic-glass';
import { attachGlassInteraction } from './glass-interact';

/**
 * Kora Apple Liquid Glass 光学引擎（DOM + SVG 静态折射贴图，零常驻 WebGL/rAF 开销）：
 * - 按每块玻璃的实际尺寸 + 当前光学预设（Apple 极清 / 强折射棱镜 / 轻磨砂水滴）现算 Squircle-Dome Snell SDF 位移图（n = 1.5）；
 * - 边缘 R/G/B 物理色散三通道按 (1+chrom) / 1 / (1-chrom) 错位折射，中心平坦区 100% 零畸变；
 * - 极清微磨砂（0.35px）+ 光学清晰度增饱和（124%），配合 12-materials.css 的 135° 局部对角高光丝与指针光池/水波纹。
 */
const NS = 'http://www.w3.org/2000/svg';
let seq = 0;

let transparencyQuery: MediaQueryList | undefined;

export interface GlassOpts { blur?: number; strength?: number; sat?: string; profile?: 'lens' | 'panel' | 'gradient' }

const rootObservers = new WeakMap<Element, { mo: MutationObserver; subs: Set<() => void> }>();

function observeRootGlass(de: Element, fn: () => void): () => void {
  let entry = rootObservers.get(de);
  if (!entry) {
    const subs = new Set<() => void>();
    const mo = new MutationObserver(() => {
      for (const cb of [...subs]) cb();
    });
    mo.observe(de, { attributes: true, attributeFilter: ['data-margin-glass', 'data-margin-glass-preset'] });
    entry = { mo, subs };
    rootObservers.set(de, entry);
  }
  entry.subs.add(fn);
  return () => {
    entry!.subs.delete(fn);
    if (!entry!.subs.size) {
      entry!.mo.disconnect();
      rootObservers.delete(de);
    }
  };
}

function createFilter(filters: SVGSVGElement, id: string, profile: GlassOpts['profile']) {
  const f = document.createElementNS(NS, 'filter');
  f.id = id;
  for (const [k, v] of Object.entries({ x: '0', y: '0', width: '1', height: '1', filterUnits: 'objectBoundingBox', 'color-interpolation-filters': 'sRGB' })) f.setAttribute(k, v);
  const img = document.createElementNS(NS, 'feImage');
  for (const [k, v] of Object.entries({ result: 'map', x: '0', y: '0', preserveAspectRatio: 'none' })) img.setAttribute(k, v);
  const disp = document.createElementNS(NS, 'feDisplacementMap');
  for (const [k, v] of Object.entries({ in: 'SourceGraphic', in2: 'map', xChannelSelector: 'R', yChannelSelector: profile === 'gradient' ? 'B' : 'G' })) disp.setAttribute(k, v);
  f.append(img, disp);
  const displacements = [disp];
  if (profile === 'lens' || profile === 'panel') {
    disp.setAttribute('result', 'dispR');
    for (const channel of ['G', 'B']) {
      const next = disp.cloneNode() as SVGFEDisplacementMapElement; next.setAttribute('result', `disp${channel}`); f.append(next); displacements.push(next);
    }
    for (const [index, channel] of ['R', 'G', 'B'].entries()) {
      const matrix = document.createElementNS(NS, 'feColorMatrix'); matrix.setAttribute('in', `disp${channel}`); matrix.setAttribute('type', 'matrix'); matrix.setAttribute('result', channel);
      const values = Array(20).fill(0); values[index * 5 + index] = 1; values[18] = 1;
      matrix.setAttribute('values', values.join(' ')); f.append(matrix);
    }
    for (const [a, b, result] of [['R', 'G', 'rg'], ['rg', 'B', 'rgb']]) {
      const blend = document.createElementNS(NS, 'feBlend'); blend.setAttribute('in', a); blend.setAttribute('in2', b); blend.setAttribute('mode', 'screen'); blend.setAttribute('result', result); f.append(blend);
    }
  }
  filters.append(f);
  return { f, img, displacements };
}

/** 给元素挂一块会按尺寸与预设重算的 Kora 液态玻璃滤镜；filters 是放滤镜的 <svg>（与元素同一个 shadow root） */
export function attachGlass(el: HTMLElement, filters: SVGSVGElement, o: GlassOpts = {}): () => void {
  const previous = el.style.backdropFilter;
  const previousMaterial = el.getAttribute('data-material');
  if (o.profile) el.dataset.material = o.profile;
  const disposeInteract = (o.profile === 'lens' || o.profile === 'panel' || el.classList.contains('upload')) && !el.classList.contains('ts-c')
    ? attachGlassInteraction(el, { ripple: o.profile !== 'panel' && !el.classList.contains('search') })
    : null;
  const id = `lg-${++seq}`;
  let disposed = false;
  let optics: ReturnType<typeof createFilter> | undefined;
  let url = '', appliedKey = '', timer = 0, revision = 0, firstMap = true;
  const de = document.documentElement;
  let appliedMap: ReturnType<typeof acquireGlassMap> | undefined;
  const transparency = transparencyQuery ??= matchMedia('(prefers-reduced-transparency: reduce)');
  const canRefract = CSS.supports('backdrop-filter', 'url(#x)') && !/Firefox|^(?=.*Safari)(?!.*(?:Chrome|Chromium|Edg|OPR))/.test(navigator.userAgent);
  let liquid = canRefract && de.dataset.marginGlass === 'liquid' && !transparency.matches;
  let presetKey = de.dataset.marginGlassPreset || 'clear';

  const currentPreset = () => glassPresetOf(de.dataset.marginGlassPreset);

  const applyScales = () => {
    if (!liquid || !optics || W < 4 || H < 4) return;
    const { img, displacements } = optics;
    img.setAttribute('width', String(W)); img.setAttribute('height', String(H));
    if (o.profile === 'lens') {
      const p = currentPreset();
      const scales = koraChromaticScales(p.refract, p.chrom, H);
      displacements.forEach((node, index) => node.setAttribute('scale', String(scales[index] ?? scales[1])));
      return;
    }
    if (o.profile === 'panel') {
      const p = currentPreset();
      const scales = koraChromaticScales(Math.min(p.refract, 30), p.chrom * 0.85, H);
      displacements.forEach((node, index) => node.setAttribute('scale', String(scales[index] ?? scales[1])));
      return;
    }
    const scale = H * (o.strength ?? .42);
    displacements.forEach((node) => node.setAttribute('scale', String(scale)));
  };

  /** 柔和磨砂沿用轻磨砂水滴基底（纯 CSS 10px 柔雾，兼顾丝滑磨砂质感与 4K 高刷 GPU 预算，零 SVG 位移贴图） */
  const softBackdrop = () => 'blur(10px) saturate(122%)';

  const paint = () => {
    if (disposed) return;
    const p = currentPreset();
    el.style.backdropFilter = transparency.matches || de.dataset.marginGlass === 'flat' ? 'none' : liquid && url
      ? o.profile === 'lens'
        ? `url(#${id}) blur(${p.frost}px) saturate(${p.sat})`
        : o.profile === 'panel'
          ? `url(#${id}) blur(${p.panelBlur}px) saturate(${p.panelSat})`
          : o.profile === 'gradient'
            ? `url(#${id}) blur(${Math.max(0.5, p.frost)}px) saturate(${o.sat ?? p.sat})`
            : `url(#${id}) blur(${o.blur ?? p.frost}px) saturate(${o.sat ?? p.sat})`
      : el.classList.contains('et-thumb') ? 'none' : o.profile === 'panel' ? '' : softBackdrop();
  };
  // 尺寸来自 ResizeObserver 的 borderBoxSize，不读 offsetWidth（避免强制布局）
  let W = 0, H = 0, cssRadius: number | undefined;
  const build = (request: number) => {
    const w = W, h = H;
    const limit = Math.min(w, h) / 2;
    cssRadius ??= parseFloat(getComputedStyle(el).borderTopLeftRadius);
    const radius = Number.isFinite(cssRadius) ? Math.max(0, Math.min(cssRadius, limit)) : limit;
    const preset = currentPreset();
    const prism = preset.id === 'prism' && (o.profile === 'lens' || o.profile === 'panel');
    const bezel = o.profile === 'lens'
      ? Math.min(limit, preset.bevel)
      : o.profile === 'panel'
        ? Math.min(limit, Math.max(10, preset.bevel + 2))
        : Math.min(limit, 18);
    const key = `${prism ? 'p:' : ''}${w}x${h}r${radius}b${bezel}`;
    if (key === appliedKey) { applyScales(); paint(); return; }
    const map = acquireGlassMap(w, h, radius, bezel, o.profile === 'gradient', prism);
    void map.ready.then((u) => {
      if (!u || disposed || request !== revision) { releaseGlassMap(map); return; }
      appliedKey = key;
      url = u;
      optics ??= createFilter(filters, id, o.profile);
      optics.img.setAttribute('href', url);
      if (appliedMap) releaseGlassMap(appliedMap);
      appliedMap = map;
      applyScales();
      paint();
    });
  };
  const scheduleBuild = () => {
    // Invalidate in-flight blobs now, not after the resize/radius debounce.
    const request = ++revision;
    clearTimeout(timer);
    if (!liquid || W < 4 || H < 4) return;
    if (firstMap) { firstMap = false; build(request); }
    else timer = window.setTimeout(() => build(request), 80);
  };
  const refreshRadius = () => {
    cssRadius = undefined;
    scheduleBuild();
  };
  const resize = (en?: ResizeObserverEntry) => {
    const b = en?.borderBoxSize?.[0];
    if (b) {
      const w = Math.round(b.inlineSize), h = Math.round(b.blockSize);
      if (w === W && h === H) return;
      W = w; H = h;
    }
    scheduleBuild();
    applyScales();
  };
  const sizes = new ResizeObserver(([en]) => resize(en));
  if (liquid) sizes.observe(el);
  const sync = () => {
    const next = canRefract && de.dataset.marginGlass === 'liquid' && !transparency.matches;
    const nextPreset = de.dataset.marginGlassPreset || 'clear';
    if (next !== liquid) {
      if (next) sizes.observe(el);
      else { sizes.disconnect(); W = H = 0; }
    }
    if (next !== liquid || nextPreset !== presetKey) {
      liquid = next;
      presetKey = nextPreset;
      applyScales();
      refreshRadius();
    }
    paint();
  };
  const stopRootObserver = observeRootGlass(de, sync);
  document.addEventListener('margin:radius', refreshRadius);
  transparency.addEventListener('change', sync);
  paint();
  const dispose = () => {
    if (disposed) return;
    disposed = true; clearTimeout(timer); sizes.disconnect(); stopRootObserver();
    disposeInteract?.();
    document.removeEventListener('margin:radius', refreshRadius);
    transparency.removeEventListener('change', sync); optics?.f.remove(); el.style.backdropFilter = previous;
    if (appliedMap) releaseGlassMap(appliedMap);
    document.removeEventListener('margin:page-dispose', dispose);
    if (previousMaterial === null) el.removeAttribute('data-material'); else el.setAttribute('data-material', previousMaterial);
  };
  document.addEventListener('margin:page-dispose', dispose, { once: true });
  return dispose;
}

/** 原版两张位移图（兜底 / 首帧），CSS 里可用 url(#lg-bar) / url(#lg-thumb) */
export function glassFilters(): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('data-margin-glass-filters', '');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '0'); svg.setAttribute('height', '0');
  svg.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;pointer-events:none';
  for (const [id, map, sd] of [['lg-bar', barMap, '0.008 0.05'], ['lg-thumb', thumbMap, '0.006 0.02']] as const) {
    const f = document.createElementNS(NS, 'filter');
    f.id = id;
    f.setAttribute('primitiveUnits', 'objectBoundingBox');
    f.setAttribute('color-interpolation-filters', 'sRGB');
    setMarkup(f, `<feImage result="map" width="100%" height="100%" x="0" y="0" preserveAspectRatio="none" href="${map}"/><feGaussianBlur in="SourceGraphic" stdDeviation="${sd}" result="blur"/><feDisplacementMap in="blur" in2="map" scale="0.5" xChannelSelector="R" yChannelSelector="G"/>`);
    svg.append(f);
  }
  addDynamicGlassFilter(svg);
  return svg;
}

/** 在 shadow root 里找到（或建好）滤镜容器 */
export function filtersIn(root: ShadowRoot): SVGSVGElement {
  return root.querySelector<SVGSVGElement>('svg[data-margin-glass-filters]') ?? root.appendChild(glassFilters());
}
