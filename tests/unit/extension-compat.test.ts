import { describe, it, expect, beforeEach } from 'vitest';
import { isExtensionNode } from '../../src/content/native-guard';
import { installRightDragGuard, isGestureContextMenu, resetRightDragGuard } from '../../src/content/ui/gesture-guard';

function fakeElement(attrs: Record<string, string | null> = {}, id = '', className = ''): Element {
  return {
    id,
    className,
    hasAttribute: (k: string) => attrs[k] !== undefined && attrs[k] !== null,
    getAttribute: (k: string) => attrs[k] ?? null,
  } as unknown as Element;
}

describe('native-guard 第三方扩展节点放行', () => {
  it('放行 popover、扩展协议 iframe/script 及 Vimium/Gesturefy 标记节点', () => {
    expect(isExtensionNode(fakeElement({ popover: 'manual' }))).toBe(true);
    expect(isExtensionNode(fakeElement({ src: 'moz-extension://abc/popup.html' }))).toBe(true);
    expect(isExtensionNode(fakeElement({ src: 'chrome-extension://xyz/pages/hud.html' }))).toBe(true);
    expect(isExtensionNode(fakeElement({ href: 'safari-web-extension://1/style.css' }))).toBe(true);
    expect(isExtensionNode(fakeElement({}, 'vimium-hint-marker-container'))).toBe(true);
    expect(isExtensionNode(fakeElement({}, '', 'vimium-reset'))).toBe(true);
    expect(isExtensionNode(fakeElement({ 'data-margin-ext': '' }))).toBe(true);
  });

  it('继续拦截原站 B 站脚本与普通 iframe', () => {
    expect(isExtensionNode(fakeElement({ src: 'https://s1.hdslb.com/bfs/static/app.js' }))).toBe(false);
    expect(isExtensionNode(fakeElement({ src: 'https://www.bilibili.com/blackboard/ad.html' }))).toBe(false);
    expect(isExtensionNode(fakeElement({}, 'bili-header', 'bili-feed4'))).toBe(false);
  });
});

describe('gesture-guard 右键拖动与鼠标手势兼容', () => {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const emit = (type: string, e: Record<string, unknown>) => {
    for (const fn of listeners.get(type) ?? []) fn({ type, ...e });
  };

  beforeEach(() => {
    resetRightDragGuard();
    if (!(globalThis as { window?: unknown }).window) {
      (globalThis as Record<string, unknown>).window = {
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          let set = listeners.get(type);
          if (!set) { set = new Set(); listeners.set(type, set); }
          set.add(fn);
        },
      };
    }
    installRightDragGuard();
  });

  it('原地右键点击放行映间自定义右键菜单', () => {
    emit('pointerdown', { button: 2, buttons: 2, clientX: 200, clientY: 200 });
    emit('pointermove', { button: -1, buttons: 2, clientX: 203, clientY: 202 });
    emit('pointerup', { button: 2, buttons: 0, clientX: 203, clientY: 202 });
    expect(isGestureContextMenu({ defaultPrevented: false, clientX: 203, clientY: 202 })).toBe(false);
  });

  it('右键拖动超过阈值判定为鼠标手势，跳过自定义右键菜单', () => {
    emit('pointerdown', { button: 2, buttons: 2, clientX: 200, clientY: 200 });
    emit('pointermove', { button: -1, buttons: 2, clientX: 245, clientY: 204 });
    emit('pointerup', { button: 2, buttons: 0, clientX: 245, clientY: 204 });
    expect(isGestureContextMenu({ defaultPrevented: false, clientX: 245, clientY: 204 })).toBe(true);
  });

  it('已被扩展 preventDefault 的 contextmenu 直接跳过', () => {
    expect(isGestureContextMenu({ defaultPrevented: true, clientX: 100, clientY: 100 })).toBe(true);
  });
});
