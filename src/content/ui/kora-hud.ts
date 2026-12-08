// From Kora / pc-activity-monitor, 液态玻璃融合交互Demo_2026-12-01/index.html.
// Source SHA-256: 89c2e097ee8bcb8130e5afb63c9100b6f1bd726d6ccecd1f86637274bb2da7e5
export function createHud(x: number, y: number) {
  return { x, y, tx: x, ty: y, vx: 0, vy: 0, dragging: true,
    squashX: 1, squashY: 1, vSqX: 0, vSqY: 0 };
}

export type Hud = ReturnType<typeof createHud>;

export function pressHud(hud: Hud) {
    // Tactile press squash (#47153)
    hud.vSqX += 1.4;
    hud.vSqY -= 1.2;
}

export function stepHud(hud: Hud, elapsedSeconds: number) {
    const dt = Math.min(0.033, Math.max(0.001, elapsedSeconds));
    // Spring-follow HUD position (tight while dragging, fluid release)
    const kPos = hud.dragging ? 340 : 190;
    const cPos = hud.dragging ? 28 : 20;
    hud.vx += ((hud.tx - hud.x) * kPos - hud.vx * cPos) * dt;
    hud.vy += ((hud.ty - hud.y) * kPos - hud.vy * cPos) * dt;
    hud.x += hud.vx * dt;
    hud.y += hud.vy * dt;

    // Velocity-reactive rubber-band squash-and-stretch (#47153)
    const speedX = Math.min(1, Math.abs(hud.vx) / 900);
    const speedY = Math.min(1, Math.abs(hud.vy) / 900);
    const targetSqX = 1 + speedX * 0.085 - speedY * 0.045;
    const targetSqY = 1 + speedY * 0.085 - speedX * 0.045;
    hud.vSqX += ((targetSqX - hud.squashX) * 260 - hud.vSqX * 19) * dt;
    hud.vSqY += ((targetSqY - hud.squashY) * 260 - hud.vSqY * 19) * dt;
    hud.squashX += hud.vSqX * dt;
    hud.squashY += hud.vSqY * dt;
    const moving = Math.max(Math.abs(hud.x - hud.tx), Math.abs(hud.y - hud.ty)) > 0.02 ||
      Math.max(Math.abs(hud.vx), Math.abs(hud.vy)) > 0.2 ||
      Math.max(Math.abs(hud.squashX - 1), Math.abs(hud.squashY - 1)) > 0.0002 ||
      Math.max(Math.abs(hud.vSqX), Math.abs(hud.vSqY)) > 0.002;
    if (!moving) {
      hud.x = hud.tx; hud.y = hud.ty;
      hud.squashX = hud.squashY = 1;
      hud.vx = hud.vy = hud.vSqX = hud.vSqY = 0;
    }
    return moving;
}

// Sample Kora's rippleField and its specular contribution on the DOM card.
export function rippleLight(radius: number, age: number) {
  const dist = radius - age * 235;
  const wave = .85 * Math.exp(-age * 2.1) * Math.sin(dist * .24) * Math.exp(-(dist * dist) / 900);
  return Math.abs(wave) * .14;
}
