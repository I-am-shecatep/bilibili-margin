/** 减少动画的统一判断：用户设置（html.margin-reduce）或系统偏好任一为真 */
const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const motionPreference = matchMedia(reducedMotionQuery);
// 动画帧会同步读取 matches。为 change 保留独立查询，避免 Chromium 内容脚本漏掉通知。
const motionChanges = matchMedia(reducedMotionQuery);
const EVENT = 'margin:motion';
const UI_EVENT = 'margin:ui-motion';

export const prefersReducedMotion = (): boolean => motionPreference.matches;

export const userReducedMotion = (): boolean =>
  document.documentElement.classList.contains('margin-reduce');

export const reducedMotion = (): boolean => userReducedMotion() || prefersReducedMotion();
export const uiReducedMotion = (): boolean => reducedMotion() || document.documentElement.classList.contains('margin-ui-still');

export function setUiEffects(on: boolean): void {
  const de = document.documentElement;
  const had = de.classList.contains('margin-ui-still');
  de.classList.toggle('margin-ui-still', !on);
  if (had !== !on) de.dispatchEvent(new CustomEvent(UI_EVENT, { bubbles: true }));
}

export function onUiMotionChange(fn: () => void): () => void {
  const stopMotion = onMotionChange(fn);
  document.addEventListener(UI_EVENT, fn);
  return () => { stopMotion(); document.removeEventListener(UI_EVENT, fn); };
}

/** 由入口脚本在设置加载 / 变化时调用；只有真正变化才通知订阅者 */
export function setUserReducedMotion(on: boolean): void {
  const de = document.documentElement;
  const had = de.classList.contains('margin-reduce');
  de.classList.toggle('margin-reduce', on);
  if (had !== on) de.dispatchEvent(new CustomEvent(EVENT, { bubbles: true }));
}

/** 订阅用户开关或系统偏好变化；可移除的组件通过返回函数解除订阅。 */
export function onMotionChange(fn: () => void): () => void {
  document.addEventListener(EVENT, fn);
  motionChanges.addEventListener('change', fn);
  return () => { document.removeEventListener(EVENT, fn); motionChanges.removeEventListener('change', fn); };
}
