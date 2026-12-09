/**
 * Kora follow-pointer drag animation engine: elastic deformation while dragging a card (--hud-scale), canvas glow and press ripples,
 * invoked by the Listening Mode card layout (music-layout.ts) among others; snaps directly into place under reduced motion or flat glass.
 */
import { createHud, pressHud, rippleLight, stepHud } from './kora-hud';
import { uiReducedMotion } from '../motion';

let propsRegistered = false;
function registerHudProperties(): void {
  if (propsRegistered) return;
  propsRegistered = true;
  if (typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function') {
    for (const name of ['--hud-scale', '--move-x', '--move-y']) {
      try { CSS.registerProperty({ name, syntax: '*', inherits: false, initialValue: name === '--hud-scale' ? '1' : '0px' }); } catch { /* ignore duplicate registration */ }
    }
  }
}

let glowSprite: HTMLCanvasElement | null = null;
function getGlowSprite(): HTMLCanvasElement | null {
  if (glowSprite) return glowSprite;
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 360;
  const sctx = sprite.getContext('2d');
  if (!sctx) return null;
  const g = sctx.createRadialGradient(180, 180, 0, 180, 180, 180);
  for (let radius = 0; radius <= 180; radius += 12) {
    const pool = Math.exp(-radius * radius / 4800);
    g.addColorStop(radius / 180, `rgba(242,250,255,${(pool * .14).toFixed(4)})`);
  }
  sctx.fillStyle = g;
  sctx.fillRect(0, 0, 360, 360);
  glowSprite = sprite;
  return sprite;
}

export function startKoraDrag(card: HTMLElement, app: HTMLElement, x: number, y: number, down: PointerEvent,
  place: (x: number, y: number) => void) {
  registerHudProperties();
  const hud = createHud(x, y);
  const box = card.getBoundingClientRect();
  const canvas = document.createElement('canvas');
  canvas.className = 'fv-hud-light';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.width = Math.max(1, Math.round(box.width));
  canvas.height = Math.max(1, Math.round(box.height));
  card.append(canvas);
  const ctx = canvas.getContext('2d');
  const sprite = ctx ? getGlowSprite() : null;
  const showLight = !matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active)').matches;
  let pointerX = down.clientX, pointerY = down.clientY;
  let frame = 0, last = performance.now(), age = 0, alpha = 0, disposed = false;
  card.dataset.hudMoving = '';
  pressHud(hud);

  function paintLight() {
    if (!ctx || !showLight) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const localX = (screen: number) => (screen - box.left - box.width / 2 - hud.x + x) / hud.squashX + box.width / 2;
    const localY = (screen: number) => (screen - box.top - box.height / 2 - hud.y + y) / hud.squashY + box.height / 2;
    const px = localX(pointerX), py = localY(pointerY);
    if (sprite && alpha > 0.002) {
      ctx.globalAlpha = alpha;
      ctx.drawImage(sprite, px - 180, py - 180);
      ctx.globalAlpha = 1;
    }
    if (age >= 1.8) return;
    const cx = localX(down.clientX), cy = localY(down.clientY);
    const center = age * 235;
    const rMin = Math.max(0, center - 76);
    const rMax = center + 76;
    if (rMax <= 0.5) return;
    // Render the entire 150px wave envelope with 1 radial-gradient annulus fill instead of 75 separate arc strokes.
    const rg = ctx.createRadialGradient(cx, cy, rMin, cx, cy, rMax);
    const span = Math.max(1e-3, rMax - rMin);
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const r = rMin + span * t;
      rg.addColorStop(t, `rgba(217,245,255,${rippleLight(r, age).toFixed(4)})`);
    }
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(cx, cy, rMax, 0, Math.PI * 2);
    if (rMin > 0.5) ctx.arc(cx, cy, rMin, 0, Math.PI * 2, true);
    ctx.fill();
  }
  function stop() {
    disposed = true; cancelAnimationFrame(frame); frame = 0;
    delete card.dataset.hudMoving;
    card.style.removeProperty('--hud-scale'); canvas.remove();
  }
  function tick(now: number) {
    frame = 0;
    if (disposed) return;
    if (uiReducedMotion() || app.dataset.glass === 'flat') { stop(); place(hud.tx, hud.ty); return; }
    const dt = Math.min(.033, Math.max(.001, (now - last) / 1000));
    last = now; age += dt;
    const moving = stepHud(hud, dt);
    const targetAlpha = hud.dragging ? 1 : 0;
    alpha += (targetAlpha - alpha) * Math.min(1, dt * 10);
    if (Math.abs(targetAlpha - alpha) < .001) alpha = targetAlpha;
    card.style.setProperty('--hud-scale', hud.squashX.toFixed(4) + ' ' + hud.squashY.toFixed(4));
    place(hud.x, hud.y); paintLight();
    if (moving || age < 1.8 || alpha !== targetAlpha) frame = requestAnimationFrame(tick);
    else if (!hud.dragging) stop();
  }
  function wake() {
    if (!frame && !disposed) { last = performance.now(); frame = requestAnimationFrame(tick); }
  }
  wake();
  return {
    move(tx: number, ty: number, event: PointerEvent) {
      hud.tx = tx; hud.ty = ty; pointerX = event.clientX; pointerY = event.clientY;
      if (disposed) place(tx, ty); else wake();
    },
    release(persist: () => void) {
      card.style.removeProperty('--hud-scale');
      persist();
      if (disposed) return;
      hud.dragging = false;
      place(hud.x, hud.y);
      card.style.setProperty('--hud-scale', hud.squashX.toFixed(4) + ' ' + hud.squashY.toFixed(4));
      wake();
    },
    stop,
  };
}
