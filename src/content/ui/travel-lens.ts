/**
 * Travel lens: a moving refraction convex-lens engine sharing a single WebGL2 context; the tab bar (tabs-indicator) and expandable tabs
 * (expandable-tabs) borrow it to draw the water-drop slider while switching / dragging; only the track's own text, icons, and badges are rasterized into an offscreen texture,
 * the idle state strictly runs 0 rAF and hands back to the static indicator; degrades to a no-op without WebGL2, with reduced motion, or in high-contrast mode.
 */
import { uiReducedMotion } from '../motion';

/**
 * 轻量原生 WebGL2 移动折射凸透镜引擎（参考 bilalgursen/liquid-glass GlassLens 物理与光学参数）：
 * - 零 React / 零外部依赖 / 严禁全页 DOM 快照：仅把轨道自身内部的文字、SVG 图标与未读角标光栅化为小型离屏纹理；
 * - 仅绘制透明画布上的折射水滴滑块本身（轮廓外 alpha=0），100% 透出底层真实壁纸与外层 Kora 棱镜玻璃；
 * - 所有控件共享单一惰性 WebGL2 上下文并绘回各自覆盖层 2D Canvas，避免抢占壁纸/背景显存；
 * - 静止态严格 0 rAF、隐藏覆盖层画布并交回静态指示器（.tabs-ind / .et-thumb）。
 */

export const LENS_SPRINGS = {
  slide: { omega: 14, zeta: 0.75 },
  drag: { omega: 40, zeta: 0.999 },
  press: { omega: 16, zeta: 0.60 },
} as const;

export const LENS_EXPAND = {
  width: 0.12,
  height: 0.35,
  landingRatio: 0.06,
} as const;

export interface LensRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TravelLensOptions {
  host: HTMLElement;
  /** Keep the selected category pill legible over the feed while it travels. */
  persistentSelection?: boolean;
  /** 返回轨道内需要折射绘制的选项元素（如 .tab / .et-btn） */
  getItems: () => HTMLElement[];
  /** 可选：返回轨道内分隔线元素（如 .et-sep） */
  getSeparators?: () => HTMLElement[];
  /** 可选：返回静态滑块元素以读取圆角与选中色参考 */
  getStaticIndicator?: () => HTMLElement | null;
  /** 可选：额外启用条件（如仅 .bar.stuck 吸顶时生效） */
  isEnabled?: () => boolean;
  /** 可选：返回透镜内部绘制选项文字/SVG 时使用的高亮前景色 */
  getHighlightColor?: () => string;
  /** 透镜从静止切入活跃或落定交回静态指示器时的回调 */
  onActiveChange?: (active: boolean) => void;
}

export interface TravelLensHandle {
  /** 当前环境与设置是否允许启动移动折射透镜 */
  canRun(): boolean;
  /** 透镜当前是否正在运行（含拖拽按住与收拢阶段） */
  isActive(): boolean;
  /** 记录静止锚点（不启动动画），用于下次切换时知道从哪出发 */
  anchor(rect: LensRect): void;
  /** 从 from（或上次锚点）膨胀滑行到 target */
  travelTo(target: LensRect, from?: LensRect): boolean;
  /** 按住/开始拖拽：原地鼓起凸透镜 */
  beginHold(start: LensRect): boolean;
  /** 拖拽过程中实时更新透镜目标中心与宽度（坐标系为 host 可见左缘，已扣除 scrollLeft） */
  dragTo(centerX: number, width: number, y?: number, h?: number): void;
  /** 松手收拢到最终落点 */
  endHold(target: LensRect): void;
  /** 立即停止动画、隐藏画布并恢复底层 DOM */
  cancel(): void;
  /** 标记离屏轨道纹理需要重绘（如角标更新、主题/字号变化） */
  markDirty(): void;
  /** 彻底销毁观察器、画布与共享引用 */
  dispose(): void;
}

/** 闭式二阶阻尼弹簧单步推进（60Hz–240Hz 全帧率无条件数值稳定） */
export function stepLensSpring(
  value: number,
  velocity: number,
  target: number,
  dt: number,
  omega: number,
  zeta: number,
): [number, number] {
  const x0 = value - target;
  if (zeta < 1) {
    const decay = zeta * omega;
    const wd = omega * Math.sqrt(1 - zeta * zeta);
    const e = Math.exp(-decay * dt);
    const c = Math.cos(wd * dt);
    const s = Math.sin(wd * dt);
    const b = (velocity + decay * x0) / wd;
    return [
      target + e * (x0 * c + b * s),
      e * (velocity * c - (decay * b + wd * x0) * s),
    ];
  }
  const e = Math.exp(-omega * dt);
  const b = velocity + omega * x0;
  return [target + e * (x0 + b * dt), e * (velocity - omega * b * dt)];
}

/** 计算给定轨道高度对应的画布外扩留白，确保膨胀 +35% 水滴与底部投影不被裁切 */
export function computeLensPadding(trackHeight: number, scrollableX: boolean) {
  return {
    padX: scrollableX ? 0 : 16,
    padTop: Math.round(trackHeight * 0.3 + 6),
    padBottom: Math.round(trackHeight * 1.1 + 8),
  };
}

const VERT_SRC = `#version 300 es
precision highp float;
out vec2 v_uv;
void main() {
  vec2 pos = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = pos;
  gl_Position = vec4(pos * 2.0 - 1.0, 0.0, 1.0);
}
`;

const FRAG_SRC = `#version 300 es
precision highp float;

in vec2 v_uv;
out vec4 fragColor;

uniform sampler2D u_front;
uniform vec2 u_canvasSize;
uniform vec2 u_trackOffset;
uniform vec2 u_trackSize;
uniform vec2 u_lensCenter;
uniform vec2 u_lensHalf;
uniform float u_cornerRadius;
uniform float u_press;
uniform float u_landing;
uniform float u_dark;
uniform float u_prism;
uniform float u_minBodyAlpha;
uniform float u_dpr;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec4 sampleTrack(vec2 posCss) {
  vec2 uv = (posCss - u_trackOffset) / max(u_trackSize, vec2(1.0));
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    return vec4(0.0);
  }
  return texture(u_front, uv);
}

void main() {
  // Top-down CSS pixel coordinates matching 2D canvas layout
  vec2 p = vec2(v_uv.x * u_canvasSize.x, (1.0 - v_uv.y) * u_canvasSize.y);
  vec2 rel = p - u_lensCenter;
  float radius = clamp(u_cornerRadius, 0.0, min(u_lensHalf.x, u_lensHalf.y));
  float sd = sdRoundedBox(rel, u_lensHalf, radius);

  float aa = 1.0 / max(u_dpr, 1.0);
  float inside = (1.0 - smoothstep(-aa * 0.75, aa * 0.75, sd));

  // Soft floating drop shadow strictly outside the lifted droplet
  vec2 shadowRel = rel - vec2(0.0, mix(1.0, 5.5, u_press));
  float sdShadow = sdRoundedBox(shadowRel, u_lensHalf * vec2(0.985, 0.94), radius);
  float shadowBlur = mix(3.5, 11.5, u_press);
  float shadowMax = (u_dark > 0.5 ? 0.34 : 0.14) * (0.20 + 0.80 * u_press);
  float shadowA = exp(-max(sdShadow, 0.0) * 2.35 / shadowBlur) * (1.0 - inside) * shadowMax;

  if (inside <= 0.001) {
    fragColor = vec4(0.0, 0.0, 0.0, shadowA);
    return;
  }

  // Dome height field (GlassLens exact bevel exponent 1 / 1.4):
  // Keep inner plateau isotropic (clean 1.085x magnification without vertical glyph stretch) and concentrate bend in outer curved bevel
  float minHalf = max(2.0, min(u_lensHalf.x, u_lensHalf.y));
  float bevel = max(4.0, minHalf * mix(0.42, 0.58, u_press));
  float u = clamp(-sd / bevel, 0.0, 1.0);
  float t = pow(u, 1.0 / 1.4);
  float h = sqrt(max(0.0, 1.0 - (1.0 - t) * (1.0 - t)));

  // Analytical SDF outward normal via tight symmetric difference
  float eps = 0.75;
  vec2 gradRaw = vec2(
    sdRoundedBox(rel + vec2(eps, 0.0), u_lensHalf, radius) - sdRoundedBox(rel - vec2(eps, 0.0), u_lensHalf, radius),
    sdRoundedBox(rel + vec2(0.0, eps), u_lensHalf, radius) - sdRoundedBox(rel - vec2(0.0, eps), u_lensHalf, radius)
  );
  float gradLen = length(gradRaw);
  vec2 gradSd = gradLen > 1e-4 ? gradRaw / gradLen : vec2(0.0);

  // Smooth bounded dome slope (zero at flat center, clean convex wrap along rim without 1/0 singularity)
  float domeSlope = (1.0 - t) * (1.0 - 0.25 * t) * smoothstep(0.0, 0.06, u);
  vec2 normalXY = gradSd * domeSlope;

  // Center gentle magnification (1.085x at full press) + organic convex rim bend + subtle RGB dispersion
  float mag = 1.0 + 0.085 * u_press;
  vec2 basePos = u_lensCenter + rel / mag;
  float refractPx = min(minHalf, 22.0) * (0.24 + 0.08 * u_prism) * u_press;
  float dispSpread = (0.06 + 0.055 * u_prism) * u_press;

  vec4 sR = sampleTrack(basePos - normalXY * refractPx * (1.0 + dispSpread));
  vec4 sG = sampleTrack(basePos - normalXY * refractPx);
  vec4 sB = sampleTrack(basePos - normalXY * refractPx * (1.0 - dispSpread));

  float chromaAmt = clamp(domeSlope * (0.32 + 0.28 * u_prism) * u_press, 0.0, 0.65);
  float refrA = clamp(max(sG.a, max(sR.a, sB.a) * (0.35 + 0.65 * chromaAmt)), 0.0, 1.0);
  vec3 refrRgb = mix(sG.rgb, vec3(sR.r, sG.g, sB.b), chromaAmt);
  refrRgb = min(refrRgb, vec3(refrA));

  // Ultra-clear crystal liquid-glass body (opens transparent while travelling so wallpaper & outer Kora glass shine through)
  float localY = clamp((rel.y / max(u_lensHalf.y, 1.0)) * 0.5 + 0.5, 0.0, 1.0);
  float bodyA = u_dark > 0.5
    ? mix(0.12, 0.048, u_press) + (1.0 - localY) * 0.032 * u_press
    : mix(0.42, 0.16, u_press) + (1.0 - localY) * 0.06 * u_press;
  bodyA = max(bodyA, u_minBodyAlpha);
  vec3 bodyCol = u_dark > 0.5
    ? mix(vec3(0.86, 0.93, 1.0), vec3(1.0), 1.0 - localY)
    : vec3(1.0, 0.996, 0.99);

  // Premultiplied base glass
  vec3 outRgb = bodyCol * bodyA;
  float outA = bodyA;

  // Composite refracted text/icons/badges OVER the glass body (premultiplied source-over)
  outRgb = refrRgb + outRgb * (1.0 - refrA);
  outA = refrA + outA * (1.0 - refrA);

  // 135° directional Fresnel rim specular + subtle bottom-right internal bounce + landing glow
  float edgeBand = pow(1.0 - h, 2.6);
  vec2 lightDir = normalize(vec2(-0.7071, -0.7071));
  float specTL = pow(max(0.0, dot(gradSd, lightDir)), 1.65);
  float specBR = pow(max(0.0, dot(gradSd, -lightDir)), 2.35) * 0.40;
  float hairline = (1.0 - smoothstep(0.25 * aa, 1.9 * aa, -sd));

  float rimStrength = (0.24 + 0.76 * (specTL + specBR)) * (0.45 + 0.55 * u_press);
  float rimA = clamp(
    edgeBand * (u_dark > 0.5 ? 0.30 : 0.44) * rimStrength
      + hairline * (u_dark > 0.5 ? 0.48 : 0.64) * (0.34 + 0.66 * (specTL + specBR)),
    0.0,
    0.86
  );

  // Subtle chromatic prism sheen in the Fresnel bevel (stronger in prism preset)
  vec3 rimTint = vec3(1.0);
  if (u_prism > 0.5) {
    float ang = dot(gradSd, vec2(0.866, -0.5));
    rimTint = mix(vec3(0.90, 0.97, 1.0), vec3(1.0, 0.93, 0.98), ang * 0.5 + 0.5);
  }

  // Brief restrained landing glow on final 6% settle
  float landA = u_landing * (0.20 * edgeBand + 0.06 * (1.0 - edgeBand)) * (u_dark > 0.5 ? 0.92 : 0.72);
  vec3 landCol = u_dark > 0.5 ? vec3(0.90, 0.96, 1.0) : vec3(1.0);

  vec3 specPremul = rimTint * rimA + landCol * landA;
  float specAlpha = clamp(rimA + landA, 0.0, 0.90);

  outRgb = min(vec3(1.0), outRgb * (1.0 - specAlpha * 0.28) + specPremul);
  outA = clamp(outA + specAlpha * (1.0 - outA), 0.0, 1.0);

  // Anti-aliased capsule edge + exterior shadow blend
  vec4 glassOut = vec4(outRgb * inside, outA * inside);
  vec4 shadowOut = vec4(0.0, 0.0, 0.0, shadowA);
  fragColor = glassOut + shadowOut * (1.0 - glassOut.a);
}
`;

interface SharedGL {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  vao: WebGLVertexArrayObject | null;
  tex: WebGLTexture;
  lost: boolean;
  u: {
    front: WebGLUniformLocation | null;
    canvasSize: WebGLUniformLocation | null;
    trackOffset: WebGLUniformLocation | null;
    trackSize: WebGLUniformLocation | null;
    lensCenter: WebGLUniformLocation | null;
    lensHalf: WebGLUniformLocation | null;
    cornerRadius: WebGLUniformLocation | null;
    press: WebGLUniformLocation | null;
    landing: WebGLUniformLocation | null;
    dark: WebGLUniformLocation | null;
    prism: WebGLUniformLocation | null;
    minBodyAlpha: WebGLUniformLocation | null;
    dpr: WebGLUniformLocation | null;
  };
  uploadedSource: HTMLCanvasElement | null;
  uploadedRev: number;
}

let sharedGL: SharedGL | null = null;
let webglSupported: boolean | null = null;
const activeInstances = new Set<() => void>();

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function getSharedGL(): SharedGL | null {
  if (webglSupported === false) return null;
  if (sharedGL && !sharedGL.lost) return sharedGL;
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      premultipliedAlpha: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'default',
    });
  } catch {
    gl = null;
  }
  if (!gl) {
    webglSupported = false;
    return null;
  }

  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    webglSupported = false;
    return null;
  }

  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    webglSupported = false;
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    webglSupported = false;
    return null;
  }

  const tex = gl.createTexture();
  if (!tex) {
    gl.deleteProgram(program);
    webglSupported = false;
    return null;
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const vao = gl.createVertexArray();
  const state: SharedGL = {
    canvas,
    gl,
    program,
    vao,
    tex,
    lost: false,
    u: {
      front: gl.getUniformLocation(program, 'u_front'),
      canvasSize: gl.getUniformLocation(program, 'u_canvasSize'),
      trackOffset: gl.getUniformLocation(program, 'u_trackOffset'),
      trackSize: gl.getUniformLocation(program, 'u_trackSize'),
      lensCenter: gl.getUniformLocation(program, 'u_lensCenter'),
      lensHalf: gl.getUniformLocation(program, 'u_lensHalf'),
      cornerRadius: gl.getUniformLocation(program, 'u_cornerRadius'),
      press: gl.getUniformLocation(program, 'u_press'),
      landing: gl.getUniformLocation(program, 'u_landing'),
      dark: gl.getUniformLocation(program, 'u_dark'),
      prism: gl.getUniformLocation(program, 'u_prism'),
      minBodyAlpha: gl.getUniformLocation(program, 'u_minBodyAlpha'),
      dpr: gl.getUniformLocation(program, 'u_dpr'),
    },
    uploadedSource: null,
    uploadedRev: -1,
  };

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    state.lost = true;
    if (sharedGL === state) sharedGL = null;
  });

  webglSupported = true;
  sharedGL = state;
  return state;
}

function releaseSharedGL(): void {
  if (!sharedGL) return;
  const s = sharedGL;
  sharedGL = null;
  try {
    if (!s.gl.isContextLost()) {
      s.gl.deleteTexture(s.tex);
      s.gl.deleteProgram(s.program);
      if (s.vao) s.gl.deleteVertexArray(s.vao);
    }
  } catch { /* ignore teardown errors */ }
  s.canvas.width = 0;
  s.canvas.height = 0;
}

// SVG -> Image WeakMap cache keyed per SVG element and highlight color string
const svgCache = new WeakMap<SVGElement, Map<string, { img: HTMLImageElement; ready: boolean }>>();
let serializer: XMLSerializer | null = null;

function getSvgImage(svg: SVGElement, color: string, onReady: () => void): HTMLImageElement | null {
  let byColor = svgCache.get(svg);
  if (!byColor) {
    byColor = new Map();
    svgCache.set(svg, byColor);
  }
  const hit = byColor.get(color);
  if (hit) return hit.ready ? hit.img : null;

  // Keep per-SVG color map bounded (theme switches stay <= 4 entries)
  if (byColor.size > 6) byColor.clear();

  try {
    serializer ??= new XMLSerializer();
    const clone = svg.cloneNode(true) as SVGElement;
    if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const cs = getComputedStyle(svg);
    const sw = cs.strokeWidth;
    if (sw && sw !== '0px') clone.setAttribute('stroke-width', sw);
    const markup = serializer.serializeToString(clone).replace(/currentColor/gi, color);
    const img = new Image();
    const entry = { img, ready: false };
    byColor.set(color, entry);
    img.onload = () => {
      entry.ready = true;
      onReady();
    };
    img.onerror = () => {
      byColor?.delete(color);
    };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    return img.complete && img.naturalWidth > 0 ? ((entry.ready = true), img) : null;
  } catch {
    return null;
  }
}

function drawRoundedRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rad = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (rad <= 0.01) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

let transparencyMedia: MediaQueryList | null = null;
function reducedTransparency(): boolean {
  if (typeof matchMedia !== 'function') return false;
  transparencyMedia ??= matchMedia('(prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)');
  return transparencyMedia.matches;
}

const NOOP_HANDLE: TravelLensHandle = {
  canRun: () => false,
  isActive: () => false,
  anchor() {},
  travelTo: () => false,
  beginHold: () => false,
  dragTo() {},
  endHold() {},
  cancel() {},
  markDirty() {},
  dispose() {},
};

export function attachTravelLens(opts: TravelLensOptions): TravelLensHandle {
  const { host } = opts;
  // Gracefully no-op in mocked unit-test DOMs without real browser primitives
  if (
    typeof document === 'undefined'
    || !document.documentElement
    || typeof host.addEventListener !== 'function'
    || typeof HTMLCanvasElement === 'undefined'
  ) {
    return NOOP_HANDLE;
  }

  const overlay = document.createElement('canvas');
  overlay.className = 'travel-lens-canvas';
  overlay.setAttribute('aria-hidden', 'true');
  const overlayCtx = overlay.getContext('2d');
  if (!overlayCtx) return NOOP_HANDLE;

  const frontCanvas = document.createElement('canvas');
  const frontCtx = frontCanvas.getContext('2d');
  if (!frontCtx) return NOOP_HANDLE;

  host.append(overlay);

  let disposed = false;
  let active = false;
  let holding = false;
  let raf = 0;
  let lastTick = 0;

  // Lens physics state (in visible track CSS coordinates, after subtracting host.scrollLeft)
  let hasAnchor = false;
  let curX = 0, curW = 0, curY = 0, curH = 0;
  let vx = 0, vw = 0;
  let targetX = 0, targetW = 0, targetY = 0, targetH = 0;
  let press = 0, vp = 0;
  let landing = 0;
  let armedLanding = false;

  // Texture & layout cache
  let dirty = true;
  let frontRev = 0;
  let dark = false, prism = false;
  let radiusLimit = Infinity;
  let lastTrackW = 0, lastTrackH = 0, lastDpr = 1;
  let lastPadX = 16, lastPadTop = 18, lastPadBottom = 48;
  let lastScrollableX = false;
  let lastScrollLeft = 0;
  const geometry = new Map<Element, { left: number; top: number; width: number; height: number }>();
  const maskBounds = new Map<HTMLElement, { left: number; width: number }>();
  const maskedEls = new Set<HTMLElement>();

  const clearItemMasks = () => {
    for (const el of maskedEls) {
      el.style.maskImage = '';
      el.style.webkitMaskImage = '';
    }
    maskedEls.clear();
  };

  const setActive = (next: boolean) => {
    if (active === next) return;
    active = next;
    host.toggleAttribute('data-lens-active', next);
    overlay.style.display = next ? 'block' : 'none';
    if (!next) {
      clearItemMasks();
      overlayCtx.clearRect(0, 0, overlay.width, overlay.height);
    }
    opts.onActiveChange?.(next);
  };

  const canRun = (): boolean => {
    if (disposed || webglSupported === false) return false;
    if (uiReducedMotion() || reducedTransparency()) return false;
    const app = host.closest<HTMLElement>('.app');
    if (app?.classList.contains('margin-reduce') || app?.classList.contains('margin-ui-still')) return false;
    const mode = app?.dataset.glass || document.documentElement.dataset.marginGlass;
    if (mode !== 'liquid' && mode !== 'soft') return false;
    if (opts.isEnabled && !opts.isEnabled()) return false;
    return true;
  };

  const resolveColors = () => {
    const app = host.closest<HTMLElement>('.app');
    const dark = (app?.dataset.theme || document.documentElement.dataset.marginTheme) === 'dark';
    const preset = app?.dataset.glassPreset || document.documentElement.dataset.marginGlassPreset || 'clear';
    const prism = (app?.dataset.glass || document.documentElement.dataset.marginGlass) === 'liquid' && preset === 'prism';
    const hiColor = opts.getHighlightColor?.()
      || getComputedStyle(host).color
      || (dark ? '#f4f4f6' : '#18181b');
    return { dark, prism, hiColor };
  };

  const rasterizeFront = (dpr: number, trackW: number, trackH: number): boolean => {
    const pw = Math.max(1, Math.round(trackW * dpr));
    const ph = Math.max(1, Math.round(trackH * dpr));
    if (frontCanvas.width !== pw || frontCanvas.height !== ph) {
      frontCanvas.width = pw;
      frontCanvas.height = ph;
    }
    frontCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    frontCtx.clearRect(0, 0, trackW, trackH);

    const hostRect = host.getBoundingClientRect();
    if (hostRect.width <= 0 || hostRect.height <= 0) return false;

    // DOMRects are viewport pixels. The texture, shader and CSS masks use the
    // track's unzoomed padding box, including on a scaled home feed.
    const scaleX = hostRect.width / host.offsetWidth;
    const scaleY = hostRect.height / host.offsetHeight;
    const insetX = host.clientLeft, insetY = host.clientTop;
    const localRect = (el: Element) => {
      const cached = geometry.get(el);
      if (cached) return cached;
      const r = el.getBoundingClientRect();
      const local = {
        left: (r.left - hostRect.left) / scaleX - insetX,
        top: (r.top - hostRect.top) / scaleY - insetY,
        width: r.width / scaleX,
        height: r.height / scaleY,
      };
      geometry.set(el, local);
      return local;
    };
    maskBounds.clear();
    const colors = resolveColors();
    dark = colors.dark;
    prism = colors.prism;
    const { hiColor } = colors;
    const radius = getComputedStyle(opts.getStaticIndicator?.() ?? host).borderTopLeftRadius;
    radiusLimit = parseFloat(radius);
    if (!Number.isFinite(radiusLimit)) radiusLimit = Infinity;

    // Draw subtle separators if present (e.g. .et-sep)
    const seps = opts.getSeparators?.() ?? [];
    for (const sep of seps) {
      if (sep.hidden) continue;
      const r = localRect(sep);
      if (r.width <= 0 || r.height <= 0) continue;
      maskBounds.set(sep, r);
      frontCtx.fillStyle = getComputedStyle(sep).backgroundColor || 'rgba(128,128,128,0.22)';
      frontCtx.fillRect(r.left, r.top, r.width, r.height);
    }

    const items = opts.getItems();
    for (const item of items) {
      if (item.hidden) continue;
      const ir = localRect(item);
      if (ir.width <= 0 || ir.height <= 0) continue;
      if (ir.left + ir.width < -8 || ir.left > trackW + 8) continue;

      maskBounds.set(item, ir);
      const svg = item.querySelector<SVGElement>(':scope > svg');
      if (svg) {
        const sr = localRect(svg);
        if (sr.width > 0 && sr.height > 0) {
          const img = getSvgImage(svg, hiColor, refreshPixels);
          if (img) {
            frontCtx.drawImage(img, sr.left, sr.top, sr.width, sr.height);
          }
        }
        // Optional visible label span (e.g. .et-labels mode)
        const span = item.querySelector<HTMLElement>(':scope > span');
        if (span) {
          const spCs = getComputedStyle(span);
          const spRect = localRect(span);
          if (spRect.width > 1 && parseFloat(spCs.opacity) > 0.05 && span.textContent?.trim()) {
            frontCtx.fillStyle = hiColor;
            frontCtx.font = `${spCs.fontWeight} ${spCs.fontSize} ${spCs.fontFamily}`;
            frontCtx.textAlign = 'center';
            frontCtx.textBaseline = 'middle';
            frontCtx.fillText(
              span.textContent.trim(),
              spRect.left + spRect.width / 2,
              spRect.top + spRect.height / 2 + 0.5,
            );
          }
        }
      } else {
        // Pure text item (e.g. .bar.stuck .tab)
        const text = item.textContent?.trim();
        if (text) {
          const cs = getComputedStyle(item);
          frontCtx.fillStyle = hiColor;
          frontCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
          frontCtx.textAlign = 'center';
          frontCtx.textBaseline = 'middle';
          const pl = parseFloat(cs.paddingLeft) || 0;
          const pr = parseFloat(cs.paddingRight) || 0;
          const pt = parseFloat(cs.paddingTop) || 0;
          const pb = parseFloat(cs.paddingBottom) || 0;
          const cx = ir.left + pl + (ir.width - pl - pr) / 2;
          const cy = ir.top + pt + (ir.height - pt - pb) / 2 + 0.5;
          frontCtx.fillText(text, cx, cy);
        }
      }

      // Unread badge (.et-badge)
      const badge = item.querySelector<HTMLElement>(':scope > .et-badge');
      if (badge && !badge.hidden) {
        const br = localRect(badge);
        if (br.width > 0 && br.height > 0) {
          const bcs = getComputedStyle(badge);
          const bx = br.left;
          const by = br.top;
          frontCtx.save();
          drawRoundedRectPath(frontCtx, bx, by, br.width, br.height, br.height / 2);
          frontCtx.fillStyle = bcs.backgroundColor || '#ff3b30';
          frontCtx.fill();
          const bText = badge.textContent?.trim();
          if (bText) {
            frontCtx.fillStyle = bcs.color || '#ffffff';
            frontCtx.font = `${bcs.fontWeight || '600'} ${bcs.fontSize || '10px'} ${bcs.fontFamily}`;
            frontCtx.textAlign = 'center';
            frontCtx.textBaseline = 'middle';
            frontCtx.fillText(bText, bx + br.width / 2, by + br.height / 2 + 0.5);
          }
          frontCtx.restore();
        }
      }
    }

    frontRev++;
    dirty = false;
    return true;
  };

  /** 仅遮罩当前正位于凸透镜下方区间的那 1–2 个原生选项，彻底避免透明透镜下双文字/双图标重影 */
  const syncItemMasks = (lensLeft: number, lensRight: number) => {
    const nextMasked = new Set<HTMLElement>();
    const feather = 2;
    for (const [el, r] of maskBounds) {
      const elL = r.left;
      const elR = elL + r.width;
      if (lensRight <= elL || lensLeft >= elR) continue;

      const cutL = Math.max(0, lensLeft - elL);
      const cutR = Math.min(r.width, lensRight - elL);
      if (cutR - cutL <= 0.5) continue;

      let maskVal: string;
      if (cutL <= 0.5 && cutR >= r.width - 0.5) {
        maskVal = 'linear-gradient(90deg, transparent, transparent)';
      } else {
        const l0 = Math.max(0, cutL - feather).toFixed(1);
        const l1 = Math.min(r.width, cutL + feather).toFixed(1);
        const r0 = Math.max(0, cutR - feather).toFixed(1);
        const r1 = Math.min(r.width, cutR + feather).toFixed(1);
        maskVal = `linear-gradient(90deg, #000 0, #000 ${l0}px, transparent ${l1}px, transparent ${r0}px, #000 ${r1}px, #000 100%)`;
      }
      el.style.maskImage = maskVal;
      el.style.webkitMaskImage = maskVal;
      nextMasked.add(el);
    }

    for (const prev of maskedEls) {
      if (!nextMasked.has(prev)) {
        prev.style.maskImage = '';
        prev.style.webkitMaskImage = '';
      }
    }
    maskedEls.clear();
    for (const el of nextMasked) maskedEls.add(el);
  };

  const renderFrame = () => {
    const s = getSharedGL();
    if (!s) {
      cancel();
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const trackW = host.clientWidth;
    const trackH = host.clientHeight;
    if (trackW <= 0 || trackH <= 0) {
      cancel();
      return;
    }

    const hostCs = getComputedStyle(host);
    const scrollableX = hostCs.overflowX !== 'visible';
    const scrollLeft = host.scrollLeft || 0;
    const { padX, padTop, padBottom } = computeLensPadding(trackH, scrollableX);

    if (
      dirty
      || trackW !== lastTrackW
      || trackH !== lastTrackH
      || dpr !== lastDpr
      || scrollLeft !== lastScrollLeft
    ) {
      if (trackW !== lastTrackW || trackH !== lastTrackH || scrollLeft !== lastScrollLeft) geometry.clear();
      lastTrackW = trackW;
      lastTrackH = trackH;
      lastDpr = dpr;
      lastScrollLeft = scrollLeft;
      if (!rasterizeFront(dpr, trackW, trackH)) return;
    }

    const cw = trackW + padX * 2;
    const ch = trackH + padTop + padBottom;
    const pw = Math.max(1, Math.round(cw * dpr));
    const ph = Math.max(1, Math.round(ch * dpr));

    if (
      overlay.width !== pw
      || overlay.height !== ph
      || padX !== lastPadX
      || padTop !== lastPadTop
      || padBottom !== lastPadBottom
      || scrollableX !== lastScrollableX
    ) {
      overlay.width = pw;
      overlay.height = ph;
      overlay.style.width = `${cw}px`;
      overlay.style.height = `${ch}px`;
      lastPadX = padX;
      lastPadTop = padTop;
      lastPadBottom = padBottom;
      lastScrollableX = scrollableX;
    }
    overlay.style.left = `${scrollLeft - padX}px`;
    overlay.style.top = `${-padTop}px`;

    if (s.canvas.width !== pw || s.canvas.height !== ph) {
      s.canvas.width = pw;
      s.canvas.height = ph;
    }

    const { gl } = s;
    gl.viewport(0, 0, pw, ph);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(s.program);
    if (s.vao) gl.bindVertexArray(s.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, s.tex);
    if (s.uploadedSource !== frontCanvas || s.uploadedRev !== frontRev) {
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frontCanvas);
      s.uploadedSource = frontCanvas;
      s.uploadedRev = frontRev;
    }

    const drawH = curH * (1 + LENS_EXPAND.height * press);
    const drawW = Math.max(curW * (1 + LENS_EXPAND.width * press), drawH);
    const centerTrackX = curX + curW * 0.5;
    const centerTrackY = curY + curH * 0.5;

    // Mask only the underlying native text/icons right inside the lens footprint
    const innerPad = Math.min(4.5, drawH * 0.10);
    syncItemMasks(centerTrackX - drawW * 0.5 + innerPad, centerTrackX + drawW * 0.5 - innerPad);

    const cornerRadius = Math.min(radiusLimit, drawH / 2);

    gl.uniform1i(s.u.front, 0);
    gl.uniform2f(s.u.canvasSize, cw, ch);
    gl.uniform2f(s.u.trackOffset, padX, padTop);
    gl.uniform2f(s.u.trackSize, trackW, trackH);
    gl.uniform2f(s.u.lensCenter, padX + centerTrackX, padTop + centerTrackY);
    gl.uniform2f(s.u.lensHalf, drawW * 0.5, drawH * 0.5);
    gl.uniform1f(s.u.cornerRadius, cornerRadius);
    gl.uniform1f(s.u.press, press);
    gl.uniform1f(s.u.landing, landing);
    gl.uniform1f(s.u.dark, dark ? 1 : 0);
    gl.uniform1f(s.u.prism, prism ? 1 : 0);
    gl.uniform1f(s.u.minBodyAlpha, opts.persistentSelection ? (dark ? 0.15 : 0.74) : 0);
    gl.uniform1f(s.u.dpr, dpr);

    // The rest of the track was cleared above. Shade only the droplet plus its
    // shadow (40 CSS px covers its tail below one 8-bit alpha level).
    const cx = padX + centerTrackX, cy = padTop + centerTrackY;
    const left = Math.max(0, Math.floor((cx - drawW / 2 - 40) * dpr));
    const top = Math.max(0, Math.floor((cy - drawH / 2 - 40) * dpr));
    const right = Math.min(pw, Math.ceil((cx + drawW / 2 + 40) * dpr));
    const bottom = Math.min(ph, Math.ceil((cy + drawH / 2 + 40) * dpr));
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(left, ph - bottom, Math.max(0, right - left), Math.max(0, bottom - top));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);

    overlayCtx.setTransform(1, 0, 0, 1, 0, 0);
    overlayCtx.clearRect(0, 0, pw, ph);
    overlayCtx.drawImage(s.canvas, 0, 0, pw, ph, 0, 0, pw, ph);
  };

  const tick = (now: number) => {
    raf = 0;
    if (disposed || !canRun()) {
      cancel();
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (now - lastTick) / 1000));
    lastTick = now;

    const spring = holding ? LENS_SPRINGS.drag : LENS_SPRINGS.slide;
    [curX, vx] = stepLensSpring(curX, vx, targetX, dt, spring.omega, spring.zeta);
    [curW, vw] = stepLensSpring(curW, vw, targetW, dt, spring.omega, spring.zeta);
    curY += (targetY - curY) * (1 - Math.exp(-dt * 24));
    curH += (targetH - curH) * (1 - Math.exp(-dt * 24));

    const dist = Math.abs(targetX - curX);
    const threshold = Math.max(2, targetW * LENS_EXPAND.landingRatio);

    if (dist > threshold) {
      armedLanding = true;
    } else if (!holding && armedLanding) {
      armedLanding = false;
      landing = 1;
    }

    const pressTarget = holding || dist > threshold ? 1 : 0;
    [press, vp] = stepLensSpring(press, vp, pressTarget, dt, LENS_SPRINGS.press.omega, LENS_SPRINGS.press.zeta);
    press = Math.max(0, Math.min(1.25, press));

    if (landing > 0.004) {
      landing *= Math.exp(-dt * 11);
    } else {
      landing = 0;
    }

    const settled = dist < 0.25
      && Math.abs(vx) < 0.8
      && Math.abs(targetW - curW) < 0.25
      && Math.abs(vw) < 0.8
      && Math.abs(targetY - curY) < 0.1
      && Math.abs(targetH - curH) < 0.1
      && Math.abs(pressTarget - press) < 0.015
      && Math.abs(vp) < 0.08
      && landing < 0.01;

    if (settled) {
      curX = targetX;
      curW = targetW;
      curY = targetY;
      curH = targetH;
      vx = vw = vp = landing = 0;
      press = pressTarget;
      armedLanding = false;
      if (holding) renderFrame();
      else setActive(false);
      return;
    }

    renderFrame();
    if (active) raf = requestAnimationFrame(tick);
  };

  const startLoop = () => {
    if (!getSharedGL()) return false;
    setActive(true);
    if (!raf) {
      lastTick = performance.now();
      renderFrame();
      if (active) raf = requestAnimationFrame(tick);
    }
    return true;
  };

  const toVisible = (r: LensRect): LensRect => ({
    x: r.x - (host.scrollLeft || 0),
    y: r.y,
    w: r.w,
    h: r.h,
  });

  const warmSvgs = () => {
    if (!canRun()) return;
    const { hiColor } = resolveColors();
    for (const item of opts.getItems()) {
      if (item.hidden) continue;
      const svg = item.querySelector<SVGElement>(':scope > svg');
      if (svg) getSvgImage(svg, hiColor, refreshPixels);
    }
  };

  const anchor = (rect: LensRect) => {
    const r = toVisible(rect);
    const first = !hasAnchor;
    hasAnchor = true;
    if (!active) {
      curX = targetX = r.x;
      curW = targetW = r.w;
      curY = targetY = r.y;
      curH = targetH = r.h;
      vx = vw = press = vp = landing = 0;
    }
    if (first) warmSvgs();
  };

  const travelTo = (target: LensRect, from?: LensRect): boolean => {
    if (!canRun()) return false;
    const dst = toVisible(target);
    if (from && !active) {
      const src = toVisible(from);
      curX = src.x;
      curW = src.w;
      curY = src.y;
      curH = src.h;
      hasAnchor = true;
    }
    if (!hasAnchor) {
      anchor(target);
      return false;
    }
    if (!active && Math.abs(dst.x - curX) < 1 && Math.abs(dst.w - curW) < 1) {
      anchor(target);
      return false;
    }
    holding = false;
    targetX = dst.x;
    targetW = dst.w;
    targetY = dst.y;
    targetH = dst.h;
    return startLoop();
  };

  const beginHold = (start: LensRect): boolean => {
    if (!canRun()) return false;
    const r = toVisible(start);
    if (!active) {
      curX = targetX = r.x;
      curW = targetW = r.w;
      curY = targetY = r.y;
      curH = targetH = r.h;
      vx = vw = 0;
    }
    hasAnchor = true;
    holding = true;
    armedLanding = false;
    landing = 0;
    dirty = true;
    return startLoop();
  };

  const dragTo = (centerX: number, width: number, y?: number, h?: number) => {
    if (!holding) return;
    targetW = Math.max(16, width);
    targetX = centerX - targetW * 0.5;
    if (y !== undefined) targetY = y;
    if (h !== undefined) targetH = h;
    if (!raf && active) {
      lastTick = performance.now();
      raf = requestAnimationFrame(tick);
    }
  };

  const endHold = (target: LensRect) => {
    const dst = toVisible(target);
    holding = false;
    targetX = dst.x;
    targetW = dst.w;
    targetY = dst.y;
    targetH = dst.h;
    armedLanding = true;
    if (!active && canRun()) {
      startLoop();
      return;
    }
    if (active && !raf) {
      lastTick = performance.now();
      raf = requestAnimationFrame(tick);
    }
  };

  const cancel = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    holding = false;
    vx = vw = press = vp = landing = 0;
    armedLanding = false;
    setActive(false);
  };

  function markDirty() {
    geometry.clear();
    refreshPixels();
  }

  function refreshPixels() {
    dirty = true;
    if (active && !raf) {
      lastTick = performance.now();
      raf = requestAnimationFrame(tick);
    }
  }

  const ro = new ResizeObserver(markDirty);
  ro.observe(host);
  // A held lens can be asleep when system accessibility preferences change.
  const preferences = matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce), (forced-colors: active), (prefers-contrast: more)');
  const onPreferences = () => { if (active && !canRun()) cancel(); };
  preferences.addEventListener('change', onPreferences);
  host.addEventListener('scroll', markDirty, { passive: true });
  const mo = new MutationObserver(records => {
    if (active && !canRun()) cancel();
    if (records.some(record => record.attributeName !== 'class')) refreshPixels();
  });
  mo.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class', 'data-margin-theme', 'data-margin-glass', 'data-margin-glass-preset', 'data-margin-accent'],
  });
  const hostMo = new MutationObserver(records => {
    // Decorative ripples and the FLIP ghost never enter the foreground texture.
    // Rebuilding the track for each glow node defeats the hover cache.
    const decoration = '.lg-ripples, .tabs-ghost';
    for (const record of records) {
      if (record.target instanceof Element && record.target.closest(decoration)) continue;
      if (record.type === 'childList' && [...record.addedNodes, ...record.removedNodes]
        .every(node => node instanceof Element && node.matches(decoration))) continue;
      if (record.type === 'attributes' && (record.attributeName === 'data-selected' || record.attributeName === 'aria-selected')) {
        refreshPixels();
        continue;
      }
      const element = record.target instanceof Element ? record.target : record.target.parentElement;
      const badge = element?.closest('.et-badge');
      if (badge) {
        geometry.delete(badge);
        refreshPixels();
        continue;
      }
      // Badges are absolutely positioned. Inserting or removing one cannot
      // move any buttons, separators or labels on the track.
      if (record.type === 'childList' && [...record.addedNodes, ...record.removedNodes]
        .every(node => node instanceof Element && node.matches('.et-badge'))) {
        for (const node of record.removedNodes) if (node instanceof Element) geometry.delete(node);
        refreshPixels();
        continue;
      }
      markDirty();
      break;
    }
  });
  hostMo.observe(host, {
    attributes: true,
    attributeFilter: ['class', 'hidden', 'aria-selected', 'data-selected', 'data-dot'],
    childList: true,
    characterData: true,
    subtree: true,
  });

  document.fonts?.ready.then(() => {
    if (!disposed) markDirty();
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancel();
    ro.disconnect();
    preferences.removeEventListener('change', onPreferences);
    mo.disconnect();
    hostMo.disconnect();
    host.removeEventListener('scroll', markDirty);
    overlay.remove();
    frontCanvas.width = 0;
    frontCanvas.height = 0;
    overlay.width = 0;
    overlay.height = 0;
    activeInstances.delete(dispose);
    if (activeInstances.size === 0) releaseSharedGL();
    document.removeEventListener('margin:page-dispose', dispose);
  };

  activeInstances.add(dispose);
  document.addEventListener('margin:page-dispose', dispose, { once: true });

  return {
    canRun,
    isActive: () => active,
    anchor,
    travelTo,
    beginHold,
    dragTo,
    endHold,
    cancel,
    markDirty,
    dispose,
  };
}
