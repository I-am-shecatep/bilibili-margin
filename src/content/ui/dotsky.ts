/* eslint-disable */
// 点阵天空：移植自 21st「Weather Widget」（vijayksingh）的 weatherScene / WeatherGlyph，去掉 React 和 Tailwind，逻辑保持原样。
import type { WeatherKind } from '../api/weather-model';
export type { WeatherKind };

/** A cloud in the sky: its centre (0–1 across and down to the horizon), its half-width in dots, and whether it is dark. */
export interface WeatherCloud {
  x: number;
  y: number;
  size: number;
  dark?: boolean;
}

/** What the sky shows. Every field is optional; amounts run 0–1. */
export interface WeatherSky {
  /** The clouds, drifting with the wind. */
  clouds?: WeatherCloud[];
  /** The clouds hide the sun, the moon and the stars. */
  overcast?: boolean;
  /** Rain under the clouds: 0.3 drizzle, 0.6 rain, 1 a downpour. */
  rain?: number;
  /** Snow falling across the sky. */
  snow?: number;
  /** Lightning from the clouds every few seconds. */
  thunder?: boolean;
  /** Bands of mist over the ground. */
  mist?: number;
  /** How hard the wind blows: the clouds drift faster and gusts streak across. */
  wind?: number;
  /** Which way the wind blows (default 1, left to right). */
  windFrom?: 1 | -1;
  /** Heat shimmering off the ground. */
  heat?: number;
  /** Birds crossing a daytime sky. */
  birds?: number;
  /** The moon's age, 0–1 (0 new, 0.5 full). Default: the phase on `date`, or full. */
  moonPhase?: number;
}

/** A sky for each kind; spread one and change what you need. */
export const WEATHER_SKIES: Record<WeatherKind, WeatherSky> = {
  clear: { birds: 2 },
  partly: {
    clouds: [
      { x: 0.18, y: 0.24, size: 3 },
      { x: 0.62, y: 0.42, size: 5 },
    ],
  },
  cloud: {
    overcast: true,
    clouds: [
      { x: 0.1, y: 0.24, size: 4 },
      { x: 0.45, y: 0.4, size: 5, dark: true },
      { x: 0.8, y: 0.2, size: 4 },
      { x: 0.65, y: 0.62, size: 3 },
    ],
  },
  drizzle: {
    overcast: true,
    rain: 0.3,
    clouds: [
      { x: 0.3, y: 0.2, size: 5 },
      { x: 0.75, y: 0.28, size: 4 },
    ],
  },
  rain: {
    overcast: true,
    rain: 0.6,
    clouds: [
      { x: 0.22, y: 0.2, size: 5, dark: true },
      { x: 0.68, y: 0.3, size: 5, dark: true },
    ],
  },
  storm: {
    overcast: true,
    rain: 1,
    thunder: true,
    wind: 0.5,
    clouds: [
      { x: 0.12, y: 0.18, size: 6, dark: true },
      { x: 0.52, y: 0.24, size: 6, dark: true },
      { x: 0.92, y: 0.14, size: 5, dark: true },
    ],
  },
  snow: {
    overcast: true,
    snow: 0.8,
    clouds: [
      { x: 0.25, y: 0.14, size: 5 },
      { x: 0.72, y: 0.2, size: 4 },
    ],
  },
  sleet: {
    overcast: true,
    snow: 0.4,
    rain: 0.4,
    clouds: [
      { x: 0.25, y: 0.16, size: 5, dark: true },
      { x: 0.7, y: 0.22, size: 4 },
    ],
  },
  mist: { mist: 0.8 },
  windy: { wind: 0.9, clouds: [{ x: 0.4, y: 0.26, size: 3 }] },
  heat: { heat: 1 },
};

/** One slot of the next hours. `temp` is in the unit you show. */
export interface WeatherHour {
  /** "Now", "12", "15"… */
  label: string;
  /** The hour of day it stands for (0–24), so night hours draw the moon. */
  hour: number;
  kind: WeatherKind;
  temp: number;
}

/** One day of the week. `low` and `high` are in the unit you show. */
export interface WeatherDay {
  /** "Today", "Sun", "Mon"… */
  name: string;
  kind: WeatherKind;
  low: number;
  high: number;
}

/* ── the sky ─────────────────────────────────────────────── */

const PITCH = 8;
const DOT = 6;
const FRAME_MS = 166;
const SUNRISE = 7.5;
const SUNSET = 19.5;
const FULL_MOON = Date.UTC(2026, 8, 26, 16, 49);
const SYNODIC = 29.530589;
const MS_PER_DAY = 86400000;

/** The moon's age on a date, 0–1 (0 new, 0.5 full). */
export function moonAge(date: Date) {
  const age = ((date.getTime() - FULL_MOON) / MS_PER_DAY / SYNODIC + 0.5) % 1;
  return age < 0 ? age + 1 : age;
}


/** Whether a dot at (dx, dy) of a disc of radius r is lit at a moon age. */
function moonLit(dx: number, r: number, age: number) {
  const lit = (1 - Math.cos(age * 2 * Math.PI)) / 2;
  const nx = dx / r;
  return age < 0.5 ? nx >= 1 - 2 * lit : nx <= -(1 - 2 * lit);
}

export type WeatherSkyLayer =
  | "off"
  | "glow"
  | "star"
  | "moonDark"
  | "moon"
  | "sun"
  | "ray"
  | "heat"
  | "bird"
  | "snow"
  | "rain"
  | "bolt"
  | "cloud"
  | "cloudDark"
  | "fog"
  | "wind"
  | "hill"
  | "hz";
export const WEATHER_SKY_LAYERS: WeatherSkyLayer[] = [
  "off",
  "glow",
  "star",
  "moonDark",
  "moon",
  "sun",
  "ray",
  "heat",
  "bird",
  "snow",
  "rain",
  "bolt",
  "cloud",
  "cloudDark",
  "fog",
  "wind",
  "hill",
  "hz",
];

const wrap = (v: number, n: number) => ((v % n) + n) % n;
const clamp = (v: number | undefined) => Math.min(1, Math.max(0, v ?? 0));

export interface WeatherSceneOptions {
  cols: number;
  rows: number;
  /** The horizon's row; the ground below it is left for words. */
  horizon: number;
  /** The time of day in hours. */
  hour: number;
  sky: WeatherSky;
  /** The frame. */
  tick?: number;
}

/**
 * One frame of a dot-matrix sky, as an SVG path per layer on an 8 pitch (6 dots). Draw them in
 * WEATHER_SKY_LAYERS order; Weather.Sky does, and you can too for a sky of your own size.
 */
export function weatherScene({
  cols,
  rows,
  horizon: hz,
  hour,
  sky,
  tick = 0,
}: WeatherSceneOptions) {
  const grid = new Map<string, WeatherSkyLayer>();
  const big = cols > 30;
  const put = (x: number, y: number, layer: WeatherSkyLayer) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= cols || y >= hz) return;
    grid.set(`${x},${y}`, layer);
  };
  const h = wrap(hour, 24);
  const day = h >= SUNRISE && h <= SUNSET;
  const td = (h - SUNRISE) / (SUNSET - SUNRISE);
  const tn = wrap(h - SUNSET, 24) / (24 - (SUNSET - SUNRISE));
  const arc = (t: number) => [
    3 + t * (cols - 7),
    hz - 1 - Math.sin(Math.PI * t) * (hz - (big ? 8 : 6)),
  ];
  const rain = clamp(sky.rain),
    snow = clamp(sky.snow),
    mist = clamp(sky.mist),
    wind = clamp(sky.wind),
    heat = clamp(sky.heat);
  const dir = sky.windFrom ?? 1;
  const covered = !!sky.overcast;

  // Dawn and dusk warm the dots along the horizon.
  if (day && (td < 0.1 || td > 0.9) && !covered) {
    for (let y = hz - 4; y < hz; y++)
      for (let x = 0; x < cols; x++) {
        if ((x + y) % 2 === 0 && (y >= hz - 2 || x % 4 === 0))
          put(x, y, "glow");
      }
  }
  if (!day && !covered) {
    for (let s = 0; s < (big ? 14 : 6); s++) {
      if (wrap(tick + s * 3, 9) !== 0)
        put(wrap(s * 17 + 5, cols), wrap(s * 7 + 1, hz - 4), "star");
    }
  }
  if (!covered) {
    if (day) {
      const r = big ? 3.5 : 2.6;
      const [px, py] = arc(td);
      const sx = Math.round(px),
        sy = Math.round(py);
      for (let dx = -4; dx <= 4; dx++)
        for (let dy = -4; dy <= 4; dy++)
          if (dx * dx + dy * dy <= r * r + 0.3) put(sx + dx, sy + dy, "sun");
      const dirs =
        wrap(tick, 4) < 2
          ? [
              [0, -1],
              [0, 1],
              [-1, 0],
              [1, 0],
            ]
          : [
              [-0.72, -0.72],
              [0.72, -0.72],
              [-0.72, 0.72],
              [0.72, 0.72],
            ];
      for (const [ddx, ddy] of dirs)
        for (let k = r + 1.6; k <= r + 2.8; k += 1)
          put(sx + ddx * k, sy + ddy * k, "ray");
      for (
        let b = 0;
        b < Math.min(3, Math.round(sky.birds ?? 0)) && (big || b < 1);
        b++
      ) {
        const bx =
          wrap(
            Math.floor(cols * 0.55) + b * 7 + dir * Math.floor(tick / 2),
            cols + 4,
          ) - 2;
        const by = (big ? 6 : 4) + b * 3;
        const up = wrap(tick, 2) === 0 ? 1 : 0;
        put(bx - 1, by - up, "bird");
        put(bx, by, "bird");
        put(bx + 1, by - up, "bird");
      }
    } else {
      // The moon in its phase: lit dots and the faint rest of the disc.
      const r = big ? 3.2 : 2.3;
      const age = sky.moonPhase ?? 0.5;
      const [qx, qy] = arc(tn);
      const mx = Math.round(qx),
        my = Math.round(qy);
      for (let dx = -4; dx <= 4; dx++)
        for (let dy = -4; dy <= 4; dy++) {
          if (dx * dx + dy * dy > r * r + 0.4) continue;
          put(mx + dx, my + dy, moonLit(dx, r, age) ? "moon" : "moonDark");
        }
    }
  }
  if (heat > 0) {
    for (let x = 1; x < cols; x += Math.max(2, Math.round(6 - heat * 2)))
      for (let y = hz - Math.round(3 + heat * 4); y < hz; y++) {
        if (wrap(y + tick, 3) === 0) put(x + wrap(y + tick, 2), y, "heat");
      }
  }
  if (snow > 0) {
    const flakes = Math.round(snow * (big ? 42 : 15));
    for (let f = 0; f < flakes; f++) {
      const sway =
        Math.round(Math.sin(tick / 3 + f)) +
        dir * Math.round((wind * 3 * Math.floor(tick / 2)) / 2);
      put(
        wrap(f * 13 + sway, cols),
        wrap(f * 7 + Math.floor(tick / 2), hz),
        "snow",
      );
    }
  }

  const drift = dir * tick * (0.25 + wind * 0.7);
  const clouds = (sky.clouds ?? []).map((c) => {
    const w = Math.max(2, Math.round(c.size * (0.55 + (0.45 * cols) / 46)));
    const cx = wrap(Math.round(c.x * cols + drift), cols + 2 * w + 4) - w - 2;
    return {
      cx,
      cy: Math.round(c.y * hz),
      w,
      layer: (c.dark ? "cloudDark" : "cloud") as WeatherSkyLayer,
    };
  });
  if (rain > 0) {
    const step = rain > 0.7 ? 1 : 2;
    const fast = rain > 0.7 ? 2 : 1;
    const gap = rain < 0.4 ? 6 : 4;
    const slant = rain > 0.7 || wind > 0.4;
    for (const { cx, cy, w } of clouds)
      for (let x = cx - w + 1; x <= cx + w - 1; x++) {
        if (wrap(x, step) !== 0) continue;
        for (let y = cy + 2; y < hz; y++)
          if (wrap(y - tick * fast + x * 3, gap) === 0)
            put(x - (slant ? dir * wrap(y, 2) : 0), y, "rain");
      }
  }
  if (
    sky.thunder &&
    clouds.length &&
    wrap(tick, 18) < 3 &&
    wrap(tick, 18) !== 1
  ) {
    const c0 = clouds[1] ?? clouds[0];
    let lx = c0.cx;
    for (let y = c0.cy + 2, step = 0; y < hz; y++, step++) {
      lx += wrap(step, 6) < 3 ? -1 : 1;
      put(lx, y, "bolt");
      put(lx + 1, y, "bolt");
    }
  }
  for (const { cx, cy, w, layer } of clouds) {
    for (let x = cx - w + 1; x <= cx + w - 1; x++) put(x, cy + 1, layer);
    for (let x = cx - w; x <= cx + w; x++) put(x, cy, layer);
    for (let x = cx - w + 1; x <= cx + w - 2; x++) put(x, cy - 1, layer);
    for (let x = cx - 1; x <= cx + 2; x++) put(x, cy - 2, layer);
    put(cx - w + 2, cy - 2, layer);
    put(cx - w + 3, cy - 2, layer);
    put(cx, cy - 3, layer);
    put(cx + 1, cy - 3, layer);
  }
  if (mist > 0) {
    const bands = (big ? [2, 5, 8, 11] : [2, 4, 7]).slice(
      0,
      Math.max(1, Math.round(mist * (big ? 4 : 3))),
    );
    bands.forEach((d, i) => {
      const way = i % 2 ? -1 : 1;
      for (let x = 0; x < cols; x++)
        if (wrap(x + way * Math.floor(tick / 2) + i * 3, 9) < 5)
          put(x, hz - d, "fog");
    });
  }
  if (wind > 0.3) {
    const gusts = Math.round(wind * (big ? 8 : 4));
    for (let g = 0; g < gusts; g++) {
      const wy = 2 + wrap(g * 5, hz - 4),
        len = 3 + (g % 3);
      const wx =
        dir > 0
          ? wrap(g * 17 + tick * 2, cols + 8) - 4
          : cols - (wrap(g * 17 + tick * 2, cols + 8) - 4) - len;
      for (let k = 0; k < len; k++) put(wx + k, wy, "wind");
      put(dir > 0 ? wx + len : wx - 1, wy - 1, "wind");
    }
  }
  // The hills on the horizon.
  for (let x = 0; x < cols; x++) {
    const hill =
      Math.max(0, Math.round(3 - Math.abs(x - cols * 0.8) / 2.4)) +
      Math.max(0, Math.round(1.6 - Math.abs(x - cols * 0.12) / 2.2));
    for (let y = hz - hill; y < hz; y++) grid.set(`${x},${y}`, "hill");
    grid.set(`${x},${hz}`, "hz");
  }

  const out = Object.fromEntries(
    WEATHER_SKY_LAYERS.map((l) => [l, ""]),
  ) as Record<WeatherSkyLayer, string>;
  const o = (PITCH - DOT) / 2;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      out[grid.get(`${x},${y}`) ?? "off"] +=
        `M${x * PITCH + o} ${y * PITCH + o}h${DOT}v${DOT}h-${DOT}Z`;
    }
  return out;
}

/* ── small dot glyphs for the hours and the week ─────────── */

type GlyphLayer =
  | "sun"
  | "moon"
  | "cloud"
  | "cloudDark"
  | "rain"
  | "bolt"
  | "fog"
  | "snow"
  | "wind";
const GLYPH_LAYERS: GlyphLayer[] = [
  "sun",
  "moon",
  "cloud",
  "cloudDark",
  "rain",
  "bolt",
  "fog",
  "snow",
  "wind",
];
// 7 × 7 dots. S sun, M moon, C cloud, D dark cloud, R rain, Z bolt, F fog, N snow, W wind.
const MINI: Record<string, string[]> = {
  sun: [
    "...S...",
    ".S...S.",
    "..SSS..",
    "S.SSS.S",
    "..SSS..",
    ".S...S.",
    "...S...",
  ],
  moon: [
    "..MMM..",
    ".MM....",
    "MM.....",
    "MM.....",
    "MM.....",
    ".MM....",
    "..MMM..",
  ],
  partly: [
    "S.S....",
    ".SSS...",
    "SSSCC..",
    ".SCCCC.",
    "CCCCCCC",
    ".CCCCC.",
    ".......",
  ],
  partlyNight: [
    "MM.....",
    "M......",
    "M..CC..",
    "MMCCCC.",
    "CCCCCCC",
    ".CCCCC.",
    ".......",
  ],
  cloud: [
    ".......",
    "..CC...",
    ".CCCCC.",
    "CCCCCCC",
    "CCCCCCC",
    ".CCCCC.",
    ".......",
  ],
  drizzle: [
    "..CC...",
    ".CCCCC.",
    "CCCCCCC",
    ".CCCCC.",
    ".......",
    ".R...R.",
    "...R...",
  ],
  rain: [
    "..DD...",
    ".DDDDD.",
    "DDDDDDD",
    ".DDDDD.",
    ".......",
    ".R.R.R.",
    "R.R.R..",
  ],
  storm: [
    "..DD...",
    ".DDDDD.",
    "DDDDDDD",
    "..Z...R",
    ".ZZ..R.",
    "..Z....",
    ".Z.....",
  ],
  snow: [
    "N..N..N",
    ".......",
    ".N..N..",
    ".......",
    "N..N..N",
    ".......",
    ".N..N..",
  ],
  sleet: [
    "..DD...",
    ".DDDDD.",
    "DDDDDDD",
    ".DDDDD.",
    ".......",
    ".N.R.N.",
    "R.N.R..",
  ],
  mist: [
    "FFFFF..",
    ".......",
    "..FFFFF",
    ".......",
    "FFFFF..",
    ".......",
    ".FFFFFF",
  ],
  windy: [
    "WWWWW..",
    ".....W.",
    "WWWWW..",
    ".......",
    "WWWWWW.",
    "......W",
    "WWWW...",
  ],
  heat: [
    ".SSS...",
    "SSSSS..",
    ".SSS...",
    ".......",
    "S.S.S.S",
    ".S.S.S.",
    ".......",
  ],
};
const miniLayer: Record<string, GlyphLayer> = {
  S: "sun",
  M: "moon",
  C: "cloud",
  D: "cloudDark",
  R: "rain",
  Z: "bolt",
  F: "fog",
  N: "snow",
  W: "wind",
};

const isDay = (hour: number) => {
  const h = wrap(hour, 24);
  return h >= SUNRISE && h <= SUNSET;
};


/** 7 × 7 点阵小图标（原 WeatherGlyph），返回 SVG 字符串 */
export function glyphSvg(kind: WeatherKind, hour = 12): string {
  const day = isDay(hour);
  const key = kind === "clear" ? (day ? "sun" : "moon") : kind === "partly" && !day ? "partlyNight" : kind;
  const paths = Object.fromEntries(GLYPH_LAYERS.map((l) => [l, ""])) as Record<GlyphLayer, string>;
  (MINI[key] ?? MINI.cloud).forEach((row, y) =>
    [...row].forEach((c, x) => {
      const l = miniLayer[c];
      if (l) paths[l] += `M${x * 3 + 0.3} ${y * 3 + 0.3}h2.4v2.4h-2.4Z`;
    }),
  );
  return `<svg class="wx-glyph" viewBox="0 0 21 21" shape-rendering="crispEdges" aria-hidden="true">${GLYPH_LAYERS.map((l) => (paths[l] ? `<path class="i-${l}" d="${paths[l]}"/>` : "")).join("")}</svg>`;
}

/** 整幅天空的 SVG 内容（按图层顺序的 path） */
export function skySvg(opts: WeatherSceneOptions): string {
  const p = weatherScene(opts);
  return WEATHER_SKY_LAYERS.map((l) => (p[l] ? `<path class="s-${l}" d="${p[l]}"/>` : "")).join("");
}
export const SKY_PITCH = PITCH;
export const FRAME = FRAME_MS;
