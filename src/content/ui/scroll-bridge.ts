/**
 * 接管页滚动桥（Gesturefy / Vimium 兼容）：
 * 接管页内容渲染在 #margin-root 的 Shadow DOM `.app` 内；Vimium 的 scroller.js 在
 * `document.scrollingElement` 不可滚时只会遍历 `document.body` 的浅层子元素，无法穿透
 * Shadow DOM，导致 j/k/d/u/gg/G 失效。
 * 这里在 `document.body` 放入一个不可见的占位高度同步器，并建立防回环的双向滚动桥：
 * - `.app` 仍是主滚动容器，原有 `app.scrollTop` 读写与鼠标滚轮零延迟；
 * - 外部扩展滚动 `document.scrollingElement`（`html`）时同步驱动 `.app.scrollTop`。
 */
export const SCROLL_SPACER_ID = 'margin-scroll-spacer';

export function attachTakeoverScrollBridge(app: HTMLElement): () => void {
  const de = document.documentElement;
  document.getElementById(SCROLL_SPACER_ID)?.remove();
  const spacer = document.createElement('div');
  spacer.id = SCROLL_SPACER_ID;
  spacer.setAttribute('aria-hidden', 'true');
  spacer.setAttribute('data-margin-ext', '');
  spacer.style.cssText = 'display:block!important;position:static;width:1px;height:0;min-height:0;margin:0;padding:0;border:0;pointer-events:none;visibility:hidden;contain:strict';

  let disposed = false;
  let heightFrame = 0;
  let lastHeight = -1;
  let lastWrittenHtmlTop: number | null = null;
  let lastWrittenAppTop: number | null = null;

  const mountSpacer = () => {
    if (disposed || !document.body) return;
    if (spacer.parentElement !== document.body) document.body.append(spacer);
    syncHeight();
  };

  const syncHeight = () => {
    if (disposed || !spacer.isConnected) return;
    const h = Math.max(0, Math.ceil(app.scrollHeight));
    if (h === lastHeight) return;
    lastHeight = h;
    spacer.style.height = `${h}px`;
    // 高度收缩可能导致浏览器夹紧 html.scrollTop 并触发 window scroll，提前同步记录避免反向覆写 app.scrollTop。
    lastWrittenHtmlTop = Math.round(de.scrollTop);
  };

  const scheduleHeight = () => {
    if (disposed || heightFrame) return;
    heightFrame = requestAnimationFrame(() => {
      heightFrame = 0;
      syncHeight();
    });
  };

  const onAppScroll = () => {
    if (disposed) return;
    const top = Math.round(app.scrollTop);
    if (lastWrittenAppTop !== null && Math.abs(top - lastWrittenAppTop) <= 1) {
      lastWrittenAppTop = null;
      return;
    }
    lastWrittenAppTop = null;
    syncHeight();
    if (Math.abs(de.scrollTop - top) > 0.5) {
      de.scrollTop = top;
      lastWrittenHtmlTop = Math.round(de.scrollTop);
    }
  };

  const onWindowScroll = () => {
    if (disposed) return;
    const top = Math.round(de.scrollTop);
    if (lastWrittenHtmlTop !== null && Math.abs(top - lastWrittenHtmlTop) <= 1) {
      lastWrittenHtmlTop = null;
      return;
    }
    lastWrittenHtmlTop = null;
    if (Math.abs(app.scrollTop - top) <= 0.5) return;
    app.scrollTop = top;
    lastWrittenAppTop = Math.round(app.scrollTop);
    // 若 app 夹紧了目标值，把 html 对齐回真实位置并标记，避免下一拍漂移。
    if (Math.abs(de.scrollTop - lastWrittenAppTop) > 1) {
      de.scrollTop = lastWrittenAppTop;
      lastWrittenHtmlTop = Math.round(de.scrollTop);
    }
  };

  const ro = new ResizeObserver(scheduleHeight);
  ro.observe(app);
  const observeChildren = () => {
    for (const child of app.children) {
      if (child instanceof HTMLElement && !child.classList.contains('bg')) ro.observe(child);
    }
  };
  observeChildren();

  const mo = new MutationObserver(() => {
    observeChildren();
    scheduleHeight();
  });
  mo.observe(app, { childList: true, subtree: true });

  app.addEventListener('scroll', onAppScroll, { passive: true });
  window.addEventListener('scroll', onWindowScroll, { passive: true });
  window.addEventListener('resize', scheduleHeight, { passive: true });

  if (document.body) mountSpacer();
  else document.addEventListener('DOMContentLoaded', mountSpacer, { once: true });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (heightFrame) cancelAnimationFrame(heightFrame);
    ro.disconnect();
    mo.disconnect();
    app.removeEventListener('scroll', onAppScroll);
    window.removeEventListener('scroll', onWindowScroll);
    window.removeEventListener('resize', scheduleHeight);
    document.removeEventListener('DOMContentLoaded', mountSpacer);
    document.removeEventListener('margin:page-dispose', dispose);
    spacer.remove();
  };
  document.addEventListener('margin:page-dispose', dispose, { once: true });
  return dispose;
}
