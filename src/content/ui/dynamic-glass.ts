/**
 * Glass edge refraction filter for dyn repost/comment cards: a one-time-baked Snell SDF bevel displacement map
 * (glass-dynamic.png) via feImage + feDisplacementMap replaces random feTurbulence noise,
 * keeping the card center 100% sharp and distortion-free with clean bending only at the bevel; an IntersectionObserver attaches the refraction class only near the viewport.
 */
import dynamicMap from '../assets/glass-dynamic.png?inline';

// Kora Squircle-Dome Snell SDF 边缘折射滤镜：
// 用一次性烘焙的物理圆角倒角位移贴图取代随机 feTurbulence 噪点，
// 保持动态转发/评论卡片中心 100% 清晰无畸变，仅在倒角边缘呈现干净玻璃弯折。
const NS = 'http://www.w3.org/2000/svg';

export function addDynamicGlassFilter(svg: SVGSVGElement): void {
  const node = (name: string, attrs: Record<string, string>) => {
    const el = document.createElementNS(NS, name);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    return el;
  };
  const filter = node('filter', {
    id: 'lg-dynamic',
    x: '0%',
    y: '0%',
    width: '100%',
    height: '100%',
    filterUnits: 'objectBoundingBox',
    'color-interpolation-filters': 'sRGB',
  });
  // Lossless straight-edge Snell SDF bevel from koraLensData(256, 128, 0, 4):
  // opaque everywhere (no alpha=0 corner spikes under premultiplied feImage) and strictly neutral inside the rim,
  // with scale 6 (±3px) so the 8px masked rim never bleeds displaced pixels into the content interior.
  filter.append(
    node('feImage', { result: 'snellMap', x: '0', y: '0', width: '100%', height: '100%', preserveAspectRatio: 'none', href: dynamicMap }),
    node('feDisplacementMap', { in: 'SourceGraphic', in2: 'snellMap', scale: '6', xChannelSelector: 'R', yChannelSelector: 'G' }),
  );
  svg.append(filter);
}

let visible: IntersectionObserver | undefined;
export function observeDynamicGlass(panel: HTMLElement): void {
  visible ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      entry.target.classList.toggle('dy-refract', entry.isIntersecting);
      if (!entry.target.isConnected) { entry.target.classList.remove('dy-refract'); visible!.unobserve(entry.target); }
    }
  }, { rootMargin: '120px 0px' });
  visible.observe(panel);
}
