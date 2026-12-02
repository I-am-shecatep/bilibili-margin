/**
 * 鼠标手势右键拖动守卫（Gesturefy / CrxMouse / SmartUp 兼容）：
 * 追踪右键（button === 2）按下后的指针位移；当拖动距离超过阈值或事件已被扩展 preventDefault 时，
 * 判定为鼠标手势，跳过映间自定义右键菜单，避免在手势结束时误弹出卡片/消息菜单。
 */
export const RIGHT_DRAG_THRESHOLD = 8;
const GESTURE_COOLDOWN_MS = 320;

let installed = false;
let tracking = false;
let downX = 0;
let downY = 0;
let dragged = false;
let lastDraggedAt = 0;

export function resetRightDragGuard(): void {
  tracking = false;
  downX = 0;
  downY = 0;
  dragged = false;
  lastDraggedAt = 0;
}

export function installRightDragGuard(): void {
  if (installed) return;
  installed = true;
  window.addEventListener('pointerdown', (e) => {
    if (e.button !== 2) return;
    tracking = true;
    downX = e.clientX;
    downY = e.clientY;
    dragged = false;
  }, { capture: true, passive: true });
  window.addEventListener('pointermove', (e) => {
    if (!tracking) return;
    if (!dragged && Math.hypot(e.clientX - downX, e.clientY - downY) > RIGHT_DRAG_THRESHOLD) {
      dragged = true;
      lastDraggedAt = performance.now();
    }
    if ((e.buttons & 2) === 0) {
      if (dragged) lastDraggedAt = performance.now();
      tracking = false;
      dragged = false;
    }
  }, { capture: true, passive: true });
  const finish = (e: PointerEvent) => {
    if (!tracking || (e.type === 'pointerup' && e.button !== 2)) return;
    if (!dragged && Math.hypot(e.clientX - downX, e.clientY - downY) > RIGHT_DRAG_THRESHOLD) {
      dragged = true;
    }
    if (dragged) lastDraggedAt = performance.now();
    tracking = false;
    dragged = false;
  };
  window.addEventListener('pointerup', finish, { capture: true, passive: true });
  window.addEventListener('pointercancel', finish, { capture: true, passive: true });
}

export function isGestureContextMenu(e: Pick<MouseEvent, 'defaultPrevented' | 'clientX' | 'clientY'>): boolean {
  if (e.defaultPrevented) return true;
  if (dragged) return true;
  if (tracking && Math.hypot(e.clientX - downX, e.clientY - downY) > RIGHT_DRAG_THRESHOLD) return true;
  return lastDraggedAt > 0 && performance.now() - lastDraggedAt < GESTURE_COOLDOWN_MS;
}
