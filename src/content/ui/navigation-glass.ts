/**
 * Top-bar liquid glass assembly: attaches the lens filter to top-bar glass elements; the upload button is an opaque accent-colored solid,
 * so it skips backdrop-filter and keeps only the material hook and pointer light effects, avoiding a wasted per-frame GPU displacement.
 */
import type { Header } from './header';
import { attachGlass } from './liquid-glass';
import { attachGlassInteraction } from './glass-interact';

export function attachNavigationGlass(header: Header, filters: SVGSVGElement): void {
  header.glass.forEach(el => attachGlass(el, filters, { profile: 'lens' }));
  const upload = header.el.querySelector<HTMLElement>('.upload');
  if (upload) {
    // 投稿按钮本身是不透明强调色实底，挂 SVG backdrop-filter 完全不可见却白白消耗每帧 4K GPU 置换；
    // 保留 data-material 样式钩子与指针光池/水波纹，省去无意义的离屏位移滤镜。
    upload.dataset.material = 'gradient';
    const dispose = attachGlassInteraction(upload, { ripple: true });
    document.addEventListener('margin:page-dispose', dispose, { once: true });
  }
}
