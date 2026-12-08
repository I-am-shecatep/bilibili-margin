// Panoramic 5-mode Hi-Fi audio visualizer for Listening Mode & compact Video View.
// All 5 modes share live FFT samples and render a deterministic static resting state when paused.
export type VisualizerMode = 'bars' | 'radial' | 'grid' | 'line' | 'dots';

const MAX_BANDS = 64;
const RADIAL_SPOKES = 48;
const LINE_BANDS = 56;
const RADIAL_COS = Float64Array.from({ length: RADIAL_SPOKES }, (_, i) => Math.cos((i / RADIAL_SPOKES) * Math.PI * 2 - Math.PI / 2));
const RADIAL_SIN = Float64Array.from({ length: RADIAL_SPOKES }, (_, i) => Math.sin((i / RADIAL_SPOKES) * Math.PI * 2 - Math.PI / 2));
const LINE_ENV = Float64Array.from({ length: LINE_BANDS }, (_, i) => Math.sin((Math.PI * i) / (LINE_BANDS - 1)) ** .75);

export function createVisualizer(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  const values = new Float32Array(MAX_BANDS);
  const peaks = new Float32Array(MAX_BANDS);
  let mode: VisualizerMode = 'grid';
  let width = 0, height = 0, color = '#e4eaf2', last = 0;
  let current: Uint8Array<ArrayBuffer> | null = null, live = false;
  let gridCols = 32, gridRows = 7, gridPaths: Path2D[][] = [];

  function bandCount(m: VisualizerMode): number {
    switch (m) {
      case 'bars': return Math.max(20, Math.min(48, Math.round(width / 13)));
      case 'radial': return 48;
      case 'grid': return gridCols;
      case 'line': return 56;
      case 'dots': return Math.max(13, Math.min(29, Math.round(width / 22) | 1));
    }
  }

  function prepareGrid() {
    gridPaths = [];
    if (mode !== 'grid' || width <= 0 || height <= 0) return;
    const compact = height < 44;
    const gap = compact ? 2 : 3;
    const targetCols = Math.max(20, Math.min(44, Math.floor((width + gap) / (compact ? 9 : 13))));
    const cols = targetCols % 2 === 0 ? targetCols : targetCols - 1;
    const cell = Math.max(2, Math.min(compact ? 4.5 : 7, (width - (cols - 1) * gap) / cols));
    const maxRows = compact ? 5 : 9;
    const rawRows = Math.max(3, Math.min(maxRows, Math.floor((height - 2 + gap) / (cell + gap))));
    const rows = rawRows % 2 ? rawRows : rawRows - 1;
    gridCols = cols;
    gridRows = rows;
    const totalW = cols * cell + (cols - 1) * gap;
    const totalH = rows * cell + (rows - 1) * gap;
    const left = (width - totalW) / 2;
    const top = (height - totalH) / 2;
    const radius = Math.min(1.8, cell * .32);
    for (let col = 0; col < cols; col++) {
      const paths: Path2D[] = [];
      const x = left + col * (cell + gap);
      for (let row = 0; row < rows; row++) {
        const path = new Path2D();
        path.roundRect(x, top + row * (cell + gap), cell, cell, radius);
        paths.push(path);
      }
      gridPaths.push(paths);
    }
  }

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    prepareGrid();
    paint(current, live);
  }

  function refresh() {
    color = getComputedStyle(canvas).color || '#e4eaf2';
    paint(current, live);
  }

  function paint(bins: Uint8Array<ArrayBuffer> | null, active: boolean) {
    current = bins;
    live = active;
    if (!ctx || width <= 0 || height <= 0) return 0;

    const now = performance.now();
    const dt = last ? Math.min(.05, (now - last) / 1000) : 1 / 30;
    last = now;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = ctx.strokeStyle = color;
    ctx.lineJoin = ctx.lineCap = 'round';

    const count = Math.min(MAX_BANDS, bandCount(mode));
    const attack = active ? 1 - Math.exp(-24 * dt) : 0;
    const release = active ? 1 - Math.exp(-7.5 * dt) : 0;
    const peakDecay = dt * .62;
    let energy = 0;

    if (!active) {
      values.fill(0);
      peaks.fill(0);
    } else {
      const maxBin = (bins?.length || 2) - 1;
      for (let i = 0; i < count; i++) {
        const distance = count > 1 ? Math.abs(i - (count - 1) / 2) / ((count - 1) / 2) : 0;
        const bin = Math.min(maxBin, Math.floor(distance ** 1.65 * 170) + 1);
        const raw = bins?.length ? bins[bin] : 0;
        const target = Math.min(1, (raw / 255) ** .78);
        const prev = values[i];
        const next = prev + (target - prev) * (target > prev ? attack : release);
        values[i] = next;
        peaks[i] = Math.max(next, Math.max(0, peaks[i] - peakDecay));
        energy += next;
      }
    }

    const midY = height / 2;

    switch (mode) {
      case 'bars': {
        const padX = 2;
        const usableW = Math.max(1, width - padX * 2);
        const pitch = usableW / count;
        const barW = Math.max(2, Math.min(5.5, pitch * .52));
        const maxH = Math.max(4, height - 10);
        const capH = Math.max(1.8, Math.min(2.6, barW * .55));

        // Subtle center reference rail
        ctx.globalAlpha = .10;
        ctx.fillRect(padX, midY - .5, usableW, 1);

        for (let i = 0; i < count; i++) {
          const v = values[i];
          const x = padX + pitch * (i + .5) - barW / 2;
          if (!active) {
            ctx.globalAlpha = .24;
            ctx.beginPath();
            ctx.roundRect(x, midY - 1.5, barW, 3, barW / 2);
            ctx.fill();
            continue;
          }
          const barH = Math.max(barW, v * maxH);
          const y = midY - barH / 2;
          ctx.globalAlpha = .24 + .76 * Math.min(1, v * 1.9);
          ctx.beginPath();
          ctx.roundRect(x, y, barW, barH, barW / 2);
          ctx.fill();

          // Studio falling peak-hold micro-caps (mirrored top & bottom)
          const pk = peaks[i];
          if (pk > .08) {
            const pkOff = Math.min(midY - capH - 1, Math.max(barH / 2 + 2.5, (pk * maxH) / 2 + 2));
            ctx.globalAlpha = .58 * Math.min(1, pk * 2.2);
            ctx.beginPath();
            ctx.roundRect(x, midY - pkOff - capH / 2, barW, capH, capH / 2);
            ctx.roundRect(x, midY + pkOff - capH / 2, barW, capH, capH / 2);
            ctx.fill();
          }
        }
        break;
      }

      case 'radial': {
        const cx = width / 2;
        const outer = Math.max(6, Math.min(width, height) / 2 - 2);
        const inner = outer * .46;
        const stroke = Math.max(1.2, Math.min(2.4, (Math.PI * 2 * inner) / count * .44));

        // Inner precision dial ring
        ctx.lineWidth = 1;
        ctx.globalAlpha = active ? .22 : .18;
        ctx.beginPath();
        ctx.arc(cx, midY, inner - 1.5, 0, Math.PI * 2);
        ctx.stroke();

        // Radial harmonic spokes (bilaterally mirrored so bass flows horizontally into flanking wings)
        ctx.lineWidth = stroke;
        const halfN = count / 2;
        const useSpokeLut = count === RADIAL_SPOKES;
        for (let i = 0; i < count; i++) {
          const cos = useSpokeLut ? RADIAL_COS[i] : Math.cos((i / count) * Math.PI * 2 - Math.PI / 2);
          const sin = useSpokeLut ? RADIAL_SIN[i] : Math.sin((i / count) * Math.PI * 2 - Math.PI / 2);
          const mirror = i < halfN ? i : count - 1 - i;
          const sampleIdx = Math.min(count - 1, Math.round((mirror / Math.max(1, halfN - 1)) * (count - 1)));
          const v = values[sampleIdx];
          const len = active ? stroke + v * (outer - inner - stroke) : stroke * 1.1;
          ctx.globalAlpha = active ? .24 + .76 * Math.min(1, v * 2.2) : .22;
          ctx.beginPath();
          ctx.moveTo(cx + cos * inner, midY + sin * inner);
          ctx.lineTo(cx + cos * (inner + len), midY + sin * (inner + len));
          ctx.stroke();
        }

        // Panoramic flanking resonance horizon wings when canvas is wide
        const wingStart = outer + 18;
        const wingEnd = width / 2 - 8;
        if (wingEnd - wingStart > 36) {
          const wingLen = wingEnd - wingStart;
          const ticks = Math.max(8, Math.min(18, Math.floor(wingLen / 11)));
          const step = wingLen / ticks;
          ctx.lineWidth = 1.6;
          for (const side of [-1, 1]) {
            ctx.globalAlpha = .10;
            ctx.beginPath();
            ctx.moveTo(cx + side * (wingStart - 4), midY);
            ctx.lineTo(cx + side * wingEnd, midY);
            ctx.stroke();

            for (let t = 0; t < ticks; t++) {
              const ratio = t / Math.max(1, ticks - 1);
              const taper = (1 - ratio * .72);
              const x = cx + side * (wingStart + (t + .5) * step);
              const sampleIdx = Math.min(count - 1, Math.floor(ratio * (count / 2)));
              const amp = active ? Math.max(2, values[sampleIdx] * (height * .34) * taper) : 2.2 * taper;
              ctx.globalAlpha = active ? (.18 + .64 * values[sampleIdx]) * taper : .18 * taper;
              ctx.beginPath();
              ctx.moveTo(x, midY - amp);
              ctx.lineTo(x, midY + amp);
              ctx.stroke();
            }
          }
        }
        break;
      }

      case 'grid': {
        const half = (gridRows - 1) / 2;
        for (let col = 0; col < gridPaths.length; col++) {
          const paths = gridPaths[col];
          const v = values[col];
          const lit = v * (half + 1.05);
          for (let row = 0; row < paths.length; row++) {
            const dist = Math.abs(row - half);
            if (!active) {
              ctx.globalAlpha = dist === 0 ? .24 : .07;
            } else {
              const amount = Math.max(0, Math.min(1, lit - dist));
              const crestBoost = amount > .15 && dist >= Math.floor(lit) - .2 ? .14 : 0;
              ctx.globalAlpha = Math.min(1, .07 + amount * .86 + crestBoost);
            }
            ctx.fill(paths[row]);
          }
        }
        break;
      }

      case 'line': {
        const amp = Math.max(4, height / 2 - 4);
        const step = width / (count - 1);
        const useLineLut = count === LINE_BANDS;
        const yAt = (i: number) => values[i] * amp * (useLineLut ? LINE_ENV[i] : Math.sin((Math.PI * i) / (count - 1)) ** .75);

        // Quiet horizon reference line
        ctx.lineWidth = 1;
        ctx.globalAlpha = active ? .12 : .24;
        ctx.beginPath();
        ctx.moveTo(0, midY);
        ctx.lineTo(width, midY);
        ctx.stroke();

        if (!active) break;

        // Translucent vertical ribbon fill between mirrored curves
        ctx.fillStyle = color;
        ctx.globalAlpha = .16;
        ctx.beginPath();
        ctx.moveTo(0, midY);
        for (let i = 1; i < count - 1; i++) {
          ctx.quadraticCurveTo(i * step, midY - yAt(i), (i + .5) * step, midY - (yAt(i) + yAt(i + 1)) / 2);
        }
        ctx.lineTo(width, midY);
        for (let i = count - 2; i >= 1; i--) {
          ctx.quadraticCurveTo(i * step, midY + yAt(i), (i - .5) * step, midY + (yAt(i) + yAt(i - 1)) / 2);
        }
        ctx.closePath();
        ctx.fill();

        // Primary upper & secondary lower mirrored oscilloscope crests
        for (const [dir, alpha, lw, scale] of [[-1, .96, 1.8, 1], [1, .42, 1.35, .86], [-1, .28, 1.1, .56]] as const) {
          ctx.lineWidth = lw;
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          ctx.moveTo(0, midY);
          for (let i = 1; i < count - 1; i++) {
            const c1 = yAt(i) * scale, c2 = yAt(i + 1) * scale;
            ctx.quadraticCurveTo(i * step, midY + dir * c1, (i + .5) * step, midY + dir * (c1 + c2) / 2);
          }
          ctx.lineTo(width, midY);
          ctx.stroke();
        }
        break;
      }

      case 'dots': {
        const pitch = width / count;
        const maxR = Math.max(2, Math.min(pitch * .28, height * .18, 6.5));
        const minR = Math.min(maxR, Math.max(1.7, maxR * .34));
        const liftSpan = Math.max(0, height / 2 - maxR - 4);

        // Delicate connecting acoustic string
        ctx.lineWidth = 1;
        ctx.globalAlpha = .11;
        ctx.beginPath();
        ctx.moveTo(pitch * .5, midY);
        ctx.lineTo(width - pitch * .5, midY);
        ctx.stroke();

        for (let i = 0; i < count; i++) {
          const x = pitch * (i + .5);
          const v = values[i];
          if (!active) {
            ctx.globalAlpha = .26;
            ctx.beginPath();
            ctx.arc(x, midY, minR, 0, Math.PI * 2);
            ctx.fill();
            continue;
          }
          const r = minR + Math.min(1, v * 1.2) * (maxR - minR);
          const lift = v * liftSpan * .78;

          // Subtle vertical stem & peak halo
          if (lift > 2) {
            ctx.lineWidth = 1;
            ctx.globalAlpha = .16 + .24 * v;
            ctx.beginPath();
            ctx.moveTo(x, midY - lift);
            ctx.lineTo(x, midY + lift);
            ctx.stroke();
          }
          if (v > .28) {
            ctx.lineWidth = 1;
            ctx.globalAlpha = .24 * v;
            ctx.beginPath();
            ctx.arc(x, midY - lift, r + 3.2, 0, Math.PI * 2);
            ctx.stroke();
          }

          // Upper primary bead + mirrored lower echo bead
          ctx.globalAlpha = .28 + .72 * Math.min(1, v * 2.1);
          ctx.beginPath();
          ctx.arc(x, midY - lift, r, 0, Math.PI * 2);
          ctx.fill();

          if (lift > 1.5) {
            ctx.globalAlpha = .18 + .38 * Math.min(1, v * 1.8);
            ctx.beginPath();
            ctx.arc(x, midY + lift, Math.max(1.4, r * .72), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        break;
      }
    }

    ctx.globalAlpha = 1;
    return energy / count;
  }

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  return {
    draw: paint,
    refresh,
    setMode(next: VisualizerMode) { mode = next; values.fill(0); peaks.fill(0); prepareGrid(); paint(current, live); },
    destroy() { observer.disconnect(); },
  };
}
