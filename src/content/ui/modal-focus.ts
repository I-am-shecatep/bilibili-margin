/**
 * Modal-layer focus management: scopes focus for stacked overlays such as Sheet, drawers, and the video modal — inert-isolates sibling nodes, Tab cycling, Esc close, and focus restoration on close.
 * Maintains a global scope stack to support nested layers; open context menus, toasts, and the minimized video dock are companion elements and are not isolated.
 */
interface Scope {
  layer: HTMLElement;
  close(): void;
  isolate(): void;
  restoreSiblings(): void;
}
const scopes: Scope[] = [];
const top = () => scopes.at(-1);
const dock = '.vm-layer[data-state="minimized"]';

export const hasModalFocus = (layer: HTMLElement): boolean => top()?.layer === layer;
export const targetsVideoDock = (event: Event): boolean =>
  event.composedPath().some(node => node instanceof Element && node.matches(dock));

function focused(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/** Isolate only siblings along the composed ancestor path; restore their prior inert state. */
export function containModalFocus(layer: HTMLElement, panel: HTMLElement, close: () => void, nested = false): () => void {
  if (!nested) top()?.close();
  const previous = focused();
  top()?.restoreSiblings();
  const saved = new Map<HTMLElement, boolean>();
  // A sheet, drawer, context menu, toast, and minimized player live beside overlays in the same shadow root.
  const modalHost = layer.matches(`.sheet-layer, .dw, [data-modal-layer="true"]`);
  const hostParent = layer.parentNode;
  const companion = (selector: string) => modalHost && hostParent ? (hostParent as ParentNode).querySelector(selector) : null;
  const scope: Scope = {
    layer, close,
    isolate() {
      let branch: Element = layer;
      while (branch.parentNode) {
        const parent = branch.parentNode;
        for (const sibling of parent.children) {
          if (modalHost && parent === hostParent && sibling.matches(`.cm, .toast, ${dock}`)) continue;
          if (sibling !== branch && sibling instanceof HTMLElement && !sibling.matches('style, script, link')) {
            saved.set(sibling, sibling.inert); sibling.inert = true;
          }
        }
        if (parent instanceof ShadowRoot) branch = parent.host;
        else if (parent instanceof Element) branch = parent;
        else break;
      }
      layer.inert = false;
    },
    restoreSiblings() {
      for (const [el, inert] of saved) el.inert = inert || el.matches('.sheet-layer[data-open="false"], .vm-layer[data-state="closed"]');
      saved.clear();
    },
  };
  scopes.push(scope);
  scope.isolate();
  const keydown = (e: KeyboardEvent) => {
    if (top() !== scope || e.key !== 'Tab' || e.defaultPrevented) return;
    const menu = companion('.cm[data-state="open"]');
    if (menu && e.composedPath().includes(menu)) return;
    const docked = companion(dock);
    const controls = 'a[href], button, input, select, textarea, iframe, [tabindex], [contenteditable="true"]';
    const items = [...panel.querySelectorAll<HTMLElement>(controls), ...(docked?.querySelectorAll<HTMLElement>(controls) ?? [])]
      .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[hidden], [inert]') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    const index = items.indexOf(focused() as HTMLElement);
    const next = index < 0 ? (e.shiftKey ? items.length - 1 : 0) : (index + (e.shiftKey ? -1 : 1) + items.length) % items.length;
    e.preventDefault(); (items[next] ?? panel).focus({ preventScroll: true });
  };
  const escape = (e: KeyboardEvent) => {
    if (top() === scope && e.key === 'Escape' && !e.isComposing && !document.fullscreenElement && !e.defaultPrevented && !targetsVideoDock(e)) {
      e.preventDefault(); e.stopImmediatePropagation(); close();
    }
  };
  const refocus = (e: FocusEvent) => {
    if (top() !== scope || e.composedPath().includes(panel)) return;
    const auxiliary = companion('.cm[data-state="open"]') ?? companion('.toast') ?? companion(dock);
    if (!auxiliary || !e.composedPath().includes(auxiliary)) panel.focus({ preventScroll: true });
  };
  document.addEventListener('keydown', keydown, true);
  // Capture in the window for stacked viewers, before an underlying drawer's document handlers.
  // Ordinary sheets bubble Escape so their search inputs and menus can consume it first.
  if (nested) window.addEventListener('keydown', escape, true);
  else document.addEventListener('keydown', escape);
  document.addEventListener('focusin', refocus, true);
  const frame = requestAnimationFrame(() => { if (top() === scope) panel.focus({ preventScroll: true }); });
  return () => {
    const index = scopes.indexOf(scope);
    if (index < 0) return;
    const wasTop = top() === scope;
    scopes.splice(index, 1);
    cancelAnimationFrame(frame);
    document.removeEventListener('keydown', keydown, true);
    if (nested) window.removeEventListener('keydown', escape, true);
    else document.removeEventListener('keydown', escape);
    document.removeEventListener('focusin', refocus, true);
    scope.restoreSiblings();
    if (wasTop) {
      top()?.isolate();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    }
  };
}
