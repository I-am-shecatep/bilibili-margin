/**
 * Listening-view card layout: the four cards (cover / track info / spectrum / lyrics) can be dragged to new positions (pointer drag or arrow-key nudges, with the Kora follow animation),
 * positions persist proportionally to chrome.storage.local with one-click restore to defaults; assembled by Listening Mode (music-mode.ts).
 */
import { startKoraDrag } from './kora-card-drag';
import { h } from '../dom';
import { uiReducedMotion } from '../motion';

const prefix = 'margin:listening-layout:';
type Position = { x: number; y: number; order: number };
const clamp = (v: number, max: number) => Math.min(Math.max(0, v), max);

export function listeningLayout(app: HTMLElement, cards: Record<string, HTMLElement>, edit: HTMLButtonElement,
  reset: HTMLButtonElement, alignPlayer: () => void, announce: (message: string) => void) {
  const main = app.querySelector('main')!;
  const names = Object.keys(cards);
  const keys = names.map(name => prefix + name);
  const positions = new Map<string, Position>();
  const offsets = new Map<string, { x: number; y: number }>();
  let editing = false, revision = 0, opened = false;
  let cancel: (() => void) | undefined;
  let motion: ReturnType<typeof startKoraDrag> | undefined;
  let movingCard: string | undefined;
  const stopMotion = () => { motion?.stop(); motion = undefined; movingCard = undefined; };
  const handles = new Map<string, HTMLButtonElement>();
  const handlesText: Record<string, string> = { cover: '封面', info: '曲目信息', spectrum: '频谱', lyrics: '歌词' };

  function bounds(name: string) {
    const card = cards[name], box = card.getBoundingClientRect(), previous = offsets.get(name);
    const left = box.left - (previous?.x ?? 0), top = box.top - (previous?.y ?? 0);
    const limit = main.getBoundingClientRect();
    const minX = 8 - left, minY = limit.top + 8 - top;
    const width = Math.max(0, app.clientWidth - card.offsetWidth - 16);
    const height = Math.max(0, limit.height - parseFloat(getComputedStyle(main).paddingBottom) - card.offsetHeight - 16);
    return { minX, minY, width, height };
  }
  function place(name: string, x: number, y: number) {
    offsets.set(name, { x, y });
    cards[name].style.setProperty('--move-x', x + 'px');
    cards[name].style.setProperty('--move-y', y + 'px');
  }
  function render() {
    if (!opened || app.dataset.view !== 'listen') return;
    const sorted = [...positions].sort((a, b) => a[1].order - b[1].order);
    sorted.forEach(([name, p], i) => {
      const b = bounds(name);
      place(name, b.minX + b.width * p.x, b.minY + b.height * p.y);
      cards[name].style.setProperty('--card-stack', String(i + 1));
    });
    alignPlayer();
  }
  function setEditing(value: boolean) {
    editing = value;
    app.toggleAttribute('data-arranging', value);
    edit.textContent = value ? '完成布局' : '调整布局';
    edit.setAttribute('aria-pressed', String(value));
    edit.setAttribute('aria-label', value ? '完成卡片布局' : '调整卡片布局');
    reset.hidden = !value;
    for (const handle of handles.values()) handle.hidden = !value;
  }
  function save(name: string, x: number, y: number, b: ReturnType<typeof bounds>) {
    const p = { x: b.width ? clamp(x - b.minX, b.width) / b.width : 0,
      y: b.height ? clamp(y - b.minY, b.height) / b.height : 0, order: Date.now() };
    positions.set(name, p);
    ++revision;
    render();
    void chrome.storage.local.set({ [prefix + name]: p }).catch(() => announce('布局保存失败'));
  }
  for (const [name, card] of Object.entries(cards)) {
    card.dataset.layoutCard = name;
    card.addEventListener('dragstart', e => { if (editing) e.preventDefault(); });
    const label = '移动' + handlesText[name];
    const handle = h('button', { type: 'button', class: 'fv-grip', 'aria-label': label,
      title: label + ' · 拖动或使用方向键', hidden: '' }, '⠿');
    card.append(handle);
    handles.set(name, handle);
    handle.addEventListener('keydown', e => {
      const d = e.shiftKey ? 32 : 8;
      const arrow: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
      if (!arrow[e.key]) return;
      e.preventDefault(); e.stopPropagation();
      stopMotion(); render();
      const p = offsets.get(name), [dx, dy] = arrow[e.key];
      save(name, (p?.x ?? 0) + dx, (p?.y ?? 0) + dy, bounds(name));
    });
    card.addEventListener('pointerdown', down => {
      if (app.dataset.view !== 'listen' || !down.isPrimary || down.button !== 0 || cancel) return;
      const target = down.target as Element;
      const grip = target.closest('.fv-grip') === handle;
      if (!grip && target.closest('button,select,input,summary,a,textarea,.lv-lines,.lv-lyric-window')) return;
      const interruptedOtherCard = movingCard !== undefined && movingCard !== name;
      stopMotion();
      if (interruptedOtherCard) render();
      const gesture = new AbortController(), opts = { signal: gesture.signal };
      let dragging = false, timer = 0, raf = 0;
      const initial = offsets.get(name) ?? { x: 0, y: 0 };
      let x = initial.x, y = initial.y;
      let b: ReturnType<typeof bounds>;
      function finish(commit: boolean) {
        clearTimeout(timer); cancelAnimationFrame(raf);
        gesture.abort(); cancel = undefined;
        card.removeAttribute('data-dragging');
        if (card.hasPointerCapture(down.pointerId)) card.releasePointerCapture(down.pointerId);
        if (!dragging) return;
        if (commit) {
          const persist = () => save(name, x, y, b);
          if (motion) motion.release(persist); else persist();
        } else { stopMotion(); place(name, initial.x, initial.y); alignPlayer(); }
      }
      function begin() {
        if (!opened || app.dataset.view !== 'listen') { finish(false); return; }
        dragging = true; b = bounds(name);
        setEditing(true); card.dataset.dragging = '';
        if (!uiReducedMotion() && app.dataset.glass !== 'flat') {
          movingCard = name;
          const affectsStage = name === 'cover' || name === 'lyrics';
          motion = startKoraDrag(card, app, x, y, down, (px, py) => {
            place(name, px, py);
            if (affectsStage) alignPlayer();
          });
        }
        card.setPointerCapture(down.pointerId);
      }
      cancel = () => finish(false);
      if (grip || editing || down.pointerType === 'mouse') { down.preventDefault(); begin(); } else timer = window.setTimeout(begin, 410);
      const move = (e: PointerEvent) => {
        if (e.pointerId !== down.pointerId) return;
        const dx = e.clientX - down.clientX, dy = e.clientY - down.clientY;
        if (!dragging) { if (Math.hypot(dx, dy) > 8) finish(false); return; }
        x = b.minX + clamp(initial.x + dx - b.minX, b.width);
        y = b.minY + clamp(initial.y + dy - b.minY, b.height);
        if (motion) { motion.move(x, y, e); return; }
        if (!raf) raf = requestAnimationFrame(() => { raf = 0; place(name, x, y); alignPlayer(); });
      };
      window.addEventListener('pointermove', move, opts);
      window.addEventListener('pointerup', e => { if (e.pointerId === down.pointerId) { move(e); if (!gesture.signal.aborted) finish(true); } }, opts);
      window.addEventListener('pointercancel', e => { if (e.pointerId === down.pointerId) finish(false); }, opts);
      window.addEventListener('blur', () => finish(false), opts);
      card.addEventListener('lostpointercapture', () => finish(false), opts);
    });
  }
  const menuTrigger = edit.closest('details')?.querySelector('summary');
  edit.addEventListener('click', () => {
    cancel?.(); stopMotion(); render(); setEditing(!editing);
    if (editing) handles.get('cover')?.focus({ preventScroll: true });
    else menuTrigger?.focus({ preventScroll: true });
  });
  reset.addEventListener('click', () => {
    cancel?.(); stopMotion(); ++revision; positions.clear(); offsets.clear();
    for (const card of Object.values(cards)) for (const prop of ['--move-x','--move-y','--card-stack']) card.style.removeProperty(prop);
    alignPlayer();
    void chrome.storage.local.remove(keys).then(() => announce('已恢复默认布局'), () => announce('布局保存失败'));
  });
  const observer = new ResizeObserver(() => { if (!cancel) { stopMotion(); render(); } });
  return {
    open() {
      opened = true; const stamp = ++revision;
      for (const el of [main, ...Object.values(cards)]) observer.observe(el);
      void chrome.storage.local.get(keys).then(values => {
        if (!opened || stamp !== revision) return;
        positions.clear(); offsets.clear();
        for (const name of names) {
          for (const prop of ['--move-x','--move-y','--card-stack']) cards[name].style.removeProperty(prop);
          const p = values[prefix + name] as Position | undefined;
          if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.order)) {
            positions.set(name, { x: clamp(p.x, 1), y: clamp(p.y, 1), order: p.order });
          }
        }
        render();
      }).catch(() => {});
    },
    close() { cancel?.(); stopMotion(); opened = false; ++revision; observer.disconnect(); setEditing(false); },
    leaveEdit() { if (!editing) return false; cancel?.(); stopMotion(); render(); setEditing(false); menuTrigger?.focus({ preventScroll: true }); return true; },
    viewChanged() { cancel?.(); stopMotion(); setEditing(false); render(); },
  };
}
