/**
 * Kora glass pointer effects: pointer light pool + click ripple on liquid / soft glass surfaces,
 * fully GPU-composited (transform / opacity only, zero rAF when idle); respects reduced-motion and flat-glass settings.
 */
import { uiReducedMotion as reducedMotion } from '../motion';

function isInteractiveGlass(el: HTMLElement): boolean {
  if (reducedMotion()) return false;
  const app = el.closest<HTMLElement>('.app');
  if (app?.classList.contains('margin-ui-still')) return false;
  const mode = document.documentElement.dataset.marginGlass;
  return mode === 'liquid' || mode === 'soft';
}

export interface GlassInteractOpts {
  /** 是否启用点击光学水波纹（大阅读面板如 / 命令面板关闭以免干扰条目点击） */
  ripple?: boolean;
  /** 大面板使用更大半径的 GPU 合成光斑 */
  large?: boolean;
}

/**
 * Kora 指针表面下光学光池 + 点击光学水波纹（全 GPU 合成层零重排/零重绘，空闲 0 rAF）：
 * - 光池挂载在独立圆角裁剪子层内，指针移动仅更新 transform: translate3d() 与 opacity，
 *   不改父级自定义属性，避免触发父级 backdrop-filter 整块重算与子树样式重算；
 * - 点击时在同一圆角裁剪层内派发纯 CSS 合成水波纹，动画结束自动回收节点。
 */
export function attachGlassInteraction(el: HTMLElement, opts: GlassInteractOpts = {}): () => void {
  const enableRipple = opts.ripple !== false;
  const radius = opts.large ? 220 : 110;
  let raf = 0;
  let lastX = 0;
  let lastY = 0;
  let active = false;
  let rect: DOMRect | null = null;
  let hover: AbortController | null = null;
  let fxHost: HTMLSpanElement | null = null;
  let glowEl: HTMLSpanElement | null = null;
  const ac = new AbortController();

  const invalidateRect = () => { rect = null; };
  const startHover = () => {
    if (hover) return;
    hover = new AbortController();
    const options = { passive: true, signal: hover.signal };
    window.addEventListener('resize', invalidateRect, options);
    const scrollOptions = { ...options, capture: true };
    window.addEventListener('scroll', invalidateRect, scrollOptions);
    // Scroll events from MARGIN's shadow DOM do not reach the window.
    const root = el.getRootNode();
    if (root !== document) root.addEventListener('scroll', invalidateRect, scrollOptions);
  };

  const ensureFxHost = (): HTMLSpanElement | null => {
    if (fxHost && fxHost.isConnected) return fxHost;
    if (typeof document.createElement !== 'function') return null;
    fxHost = document.createElement('span');
    fxHost.className = 'lg-ripples';
    fxHost.setAttribute('aria-hidden', 'true');
    el.append(fxHost);
    return fxHost;
  };

  const ensureGlow = (): HTMLSpanElement | null => {
    if (glowEl && glowEl.isConnected) return glowEl;
    const host = ensureFxHost();
    if (!host) return null;
    glowEl = document.createElement('span');
    glowEl.className = opts.large ? 'lg-glow lg-glow--lg' : 'lg-glow';
    glowEl.setAttribute('aria-hidden', 'true');
    host.append(glowEl);
    return glowEl;
  };

  const flush = () => {
    raf = 0;
    if (!isInteractiveGlass(el)) { clearGlow(); return; }
    const r = rect ??= el.getBoundingClientRect();
    const glow = ensureGlow();
    if (!glow) return;
    const x = lastX - r.left - radius;
    const y = lastY - r.top - radius;
    glow.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
    if (!active) { active = true; glow.style.opacity = '1'; }
  };

  const clearGlow = () => {
    hover?.abort();
    hover = null;
    invalidateRect();
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (active) {
      active = false;
      if (glowEl) glowEl.style.opacity = '0';
    }
  };

  el.addEventListener('pointerenter', (e: PointerEvent) => {
    if (e.pointerType !== 'touch' && isInteractiveGlass(el)) startHover();
  }, { passive: true, signal: ac.signal });
  el.addEventListener('pointermove', (e: PointerEvent) => {
    if (e.pointerType === 'touch' || (!raf && !isInteractiveGlass(el))) { clearGlow(); return; }
    startHover();
    lastX = e.clientX;
    lastY = e.clientY;
    if (!raf) raf = requestAnimationFrame(flush);
  }, { passive: true, signal: ac.signal });

  el.addEventListener('pointerleave', clearGlow, { passive: true, signal: ac.signal });
  el.addEventListener('pointercancel', clearGlow, { passive: true, signal: ac.signal });

  if (enableRipple) {
    el.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0 || !isInteractiveGlass(el)) return;
      const r = hover && e.pointerType !== 'touch' ? (rect ??= el.getBoundingClientRect()) : el.getBoundingClientRect();
      if (r.width < 12 || r.height < 12) return;
      const host = ensureFxHost();
      if (!host) return;
      const wave = document.createElement('span');
      wave.className = 'lg-ripple';
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const maxR = Math.hypot(Math.max(x, r.width - x), Math.max(y, r.height - y));
      wave.style.left = `${x.toFixed(1)}px`;
      wave.style.top = `${y.toFixed(1)}px`;
      wave.style.setProperty('--rr', `${Math.round(maxR * 2.1)}px`);
      wave.addEventListener('animationend', () => wave.remove(), { once: true });
      host.append(wave);
      const maxChildren = glowEl ? 5 : 4;
      while (host.childElementCount > maxChildren) {
        const first = host.firstElementChild;
        if (!first) break;
        if (first === glowEl) first.nextElementSibling?.remove();
        else first.remove();
      }
    }, { passive: true, signal: ac.signal });
  }

  el.setAttribute('data-kora-ptr', '');
  return () => {
    ac.abort();
    clearGlow();
    fxHost?.remove();
    fxHost = null;
    glowEl = null;
    el.removeAttribute('data-kora-ptr');
  };
}
