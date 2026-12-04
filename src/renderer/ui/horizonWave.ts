import { fx } from '../core/fx';
import { appBus } from '../core/appBus';
import { player } from '../core/player';

const RULER_ABOVE_BOTTOM = 62;
const CANVAS_BOTTOM_GAP = 56;
const BIN_LO = 2;
const BIN_HI = 340;
const COLOR_READ_MS = 90;
const RISE_EASE = 10;
const FALL_EASE = 5.5;
const TARGET_MS = 33;
const DECAY_RATE = 7;
const MAX_FALL_PER_SEC = 2.5;
const LAND_EPS = 0.02;
const DB_FLOOR = -75;
const DB_CEIL = -12;
const SOFT_FLOOR = DB_FLOOR - 12;
const EAR_WEIGHT = 0.45;

function aWeightDb(freq: number): number {
  const f2 = freq * freq;
  const ra =
    (12194 * 12194 * f2 * f2) /
    ((f2 + 20.6 * 20.6) *
      Math.sqrt((f2 + 107.7 * 107.7) * (f2 + 737.9 * 737.9)) *
      (f2 + 12194 * 12194));
  return 20 * Math.log10(ra) + 2;
}

interface WaveProfile {
  id: string;
  handleKey: string;
  peakShare: number;
  peakMin: number;
  dim: number;
  static?: boolean;
}

const FULL: WaveProfile = { id: 'horizon-wave', handleKey: '__horizonWave', peakShare: 0.12, peakMin: 72, dim: 1 };
const QUIET: WaveProfile = { id: 'horizon-wave-quiet', handleKey: '__horizonWaveQuiet', peakShare: 0.08, peakMin: 48, dim: 0.62, static: true };

interface WaveColors {
  glow: [number, number, number];
  base: [number, number, number];
}

const DEFAULT_COLORS: WaveColors = { glow: [59, 63, 79], base: [37, 40, 49] };

function parseColor(raw: string): [number, number, number] | null {
  const match = raw.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function rgba(c: [number, number, number], a: number): string {
  return `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;
}

function towardWhite(c: [number, number, number], k: number): [number, number, number] {
  return [c[0] + (255 - c[0]) * k, c[1] + (255 - c[1]) * k, c[2] + (255 - c[2]) * k];
}

function readTimelineScale(): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue('--timeline-lyric-scale').trim();
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) && n > 0 ? n : 1.55;
}

function readColors(): WaveColors {
  const cs = getComputedStyle(document.documentElement);
  const glow = parseColor(cs.getPropertyValue('--hz-glow'));
  const base = parseColor(cs.getPropertyValue('--hz-a'));
  return {
    glow: glow ?? DEFAULT_COLORS.glow,
    base: base ?? DEFAULT_COLORS.base,
  };
}

function mountWave(
  host: HTMLElement,
  profile: WaveProfile,
  gate: () => boolean,
  watchEl: Element | null,
  watchAttrs: string[],
): void {
  const canvas = document.createElement('canvas');
  canvas.id = profile.id;
  canvas.setAttribute('aria-hidden', 'true');
  host.append(canvas);
  const ctx = canvas.getContext('2d');
  if (ctx === null) return;

  let cols = 0;
  let heights = new Float32Array(0);
  let blurred = new Float32Array(0);
  let targets = new Float32Array(0);
  let cssW = 0;
  let cssH = 0;
  let peakPx = 0;
  let rulerY = 0;
  let colors: WaveColors = DEFAULT_COLORS;
  let lastColorRead = 0;
  let lastTargetRead = 0;
  let raf = 0;
  let alive = false;
  let lastNow = 0;
  let overrideData: Float32Array | null = null;

  const measure = (): void => {
    const dpr = window.devicePixelRatio || 1;
    cssW = host.clientWidth;
    peakPx = profile.static
      ? Math.round((9 + 22 * (fx.timelineLyrics ? readTimelineScale() : 1.25)) * 2.13)
      : Math.max(profile.peakMin, Math.round(window.innerHeight * profile.peakShare));
    cssH = peakPx + 24;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    rulerY = cssH - (RULER_ABOVE_BOTTOM - CANVAS_BOTTOM_GAP);
    const nextCols = Math.max(32, Math.min(60, Math.round(cssW / 32)));
    if (nextCols !== cols) {
      cols = nextCols;
      const nextH = new Float32Array(cols);
      for (let i = 0; i < cols && i < heights.length; i++) nextH[i] = heights[i] ?? 0;
      heights = nextH;
      blurred = new Float32Array(cols);
      targets = new Float32Array(cols);
    }
  };

  const paintPool = (): void => {
    ctx.fillStyle = rgba(towardWhite(colors.glow, 0.35), 0.45 * profile.dim);
    ctx.fillRect(0, rulerY, cssW, 1);
  };

  const paintFloorLine = (lift: number): void => {
    ctx.strokeStyle = rgba(towardWhite(colors.glow, 0.35 * lift), (0.5 + 0.4 * lift) * profile.dim);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, rulerY);
    ctx.lineTo(cssW, rulerY);
    ctx.stroke();
  };

  const paintResting = (): void => {
    ctx.clearRect(0, 0, cssW, cssH);
    paintPool();
    if (profile.static) {
      const grad = ctx.createLinearGradient(0, rulerY, 0, rulerY - peakPx);
      grad.addColorStop(0, rgba(colors.glow, 0.68 * profile.dim));
      grad.addColorStop(0.55, rgba(colors.glow, 0.22 * profile.dim));
      grad.addColorStop(1, rgba(colors.glow, 0));
      ctx.fillStyle = grad;
      ctx.fillRect(0, rulerY - peakPx, cssW, peakPx);
    }
  };

  const paintRidge = (): void => {
    ctx.clearRect(0, 0, cssW, cssH);
    const grad = ctx.createLinearGradient(0, rulerY, 0, rulerY - peakPx);
    grad.addColorStop(0, rgba(towardWhite(colors.glow, 0.35), 0.45 * profile.dim));
    grad.addColorStop(0.5, rgba(colors.glow, 0.45 * profile.dim));
    grad.addColorStop(0.75, rgba(colors.base, 0.45 * profile.dim));
    grad.addColorStop(1, rgba(colors.base, 0.45 * profile.dim));
    paintPool();
    ctx.fillStyle = grad;
    ctx.beginPath();
    const stepX = cssW / (cols - 1);
    const yAt = (idx: number): number => rulerY - (heights[Math.max(0, Math.min(cols - 1, idx))] ?? 0) * peakPx;
    ctx.moveTo(0, yAt(0));
    for (let i = 0; i < cols - 1; i++) {
      const x0 = Math.max(0, i - 1) * stepX;
      const y0 = yAt(i - 1);
      const x1 = i * stepX;
      const y1 = yAt(i);
      const x2 = (i + 1) * stepX;
      const y2 = yAt(i + 1);
      const x3 = Math.min(cols - 1, i + 2) * stepX;
      const y3 = yAt(i + 2);
      const cp1x = x1 + (x2 - x0) / 6;
      const cp1y = Math.min(rulerY, y1 + (y2 - y0) / 6);
      const cp2x = x2 - (x3 - x1) / 6;
      const cp2y = Math.min(rulerY, y2 - (y3 - y1) / 6);
      ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, x2, y2);
    }
    ctx.lineTo(cssW, rulerY);
    ctx.lineTo(0, rulerY);
    ctx.closePath();
    ctx.fill();
  };

  const tick = (now: number): void => {
    if (!gate() || !fx.wave) {
      ctx.clearRect(0, 0, cssW, cssH);
      alive = false;
      raf = 0;
      return;
    }
    if (profile.static) {
      if (now - lastColorRead > COLOR_READ_MS) {
        colors = readColors();
        lastColorRead = now;
      }
      paintResting();
      alive = false;
      raf = 0;
      return;
    }
    const dt = Math.min(1.0, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    if (now - lastColorRead > COLOR_READ_MS) {
      colors = readColors();
      lastColorRead = now;
    }
    const playing = player.playing;
    if (playing && now - lastTargetRead >= TARGET_MS) {
      lastTargetRead = now;
      const spectrum = overrideData !== null ? { data: overrideData, binHz: 23.4 } : player.floatSpectrum();
      if (spectrum !== null) {
        const data = spectrum.data;
        const rawMax = Math.max(1, cols - 1);
        for (let i = 0; i < cols; i++) {
          const c = BIN_LO * Math.pow(BIN_HI / BIN_LO, i / rawMax);
          const halfW = Math.max(0.5, c * 0.04);
          const lo = Math.max(BIN_LO, Math.floor(c - halfW));
          const hi = Math.min(BIN_HI, Math.max(lo + 1, Math.ceil(c + halfW)));
          let peakDb = -200;
          let sumDb = 0;
          for (let b = lo; b <= hi; b++) {
            const v = data[b] ?? -200;
            if (v > peakDb) peakDb = v;
            sumDb += v;
          }
          const avgDb = sumDb / (hi - lo + 1);
          const bandDb = peakDb * 0.45 + avgDb * 0.55;
          const centerBin = (lo + hi) / 2;
          const weighted = bandDb + aWeightDb(centerBin * spectrum.binHz) * EAR_WEIGHT;
          const raw = (weighted - SOFT_FLOOR) / (DB_CEIL - SOFT_FLOOR);
          const clamped = Math.max(0, Math.min(1, raw));
          blurred[i] = Math.pow(clamped, 1.6);
        }
        for (let i = 0; i < cols; i++) {
          const w1 = blurred[Math.max(0, i - 1)] ?? 0;
          const w2 = blurred[i] ?? 0;
          const w3 = blurred[Math.min(cols - 1, i + 1)] ?? 0;
          targets[i] = (w1 + 4 * w2 + w3) / 6;
        }
      }
    }
    let maxH = 0;
    if (playing) {
      const riseK = 1 - Math.exp(-RISE_EASE * dt);
      const fallK = 1 - Math.exp(-FALL_EASE * dt);
      for (let i = 0; i < cols; i++) {
        const cur = heights[i] ?? 0;
        const target = targets[i] ?? 0;
        const diff = target - cur;
        const next = cur + diff * (diff > 0 ? riseK : fallK);
        heights[i] = next;
        if (next > maxH) maxH = next;
      }
    } else {
      for (let i = 0; i < cols; i++) {
        const h = heights[i] ?? 0;
        const fall = Math.min(DECAY_RATE * h, MAX_FALL_PER_SEC) * dt;
        const next = h - fall > LAND_EPS ? h - fall : 0;
        heights[i] = next;
        if (next > maxH) maxH = next;
      }
    }
    if (!playing && maxH <= 0) {
      paintResting();
      alive = false;
      raf = 0;
      return;
    }
    paintRidge();
    raf = requestAnimationFrame(tick);
  };

  const wake = (): void => {
    if (alive) return;
    if (!gate() || !fx.wave) return;
    alive = true;
    lastNow = performance.now();
    measure();
    raf = requestAnimationFrame(tick);
  };

  const park = (): void => {
    if (raf !== 0) cancelAnimationFrame(raf);
    raf = 0;
    alive = false;
    ctx.clearRect(0, 0, cssW, cssH);
  };

  const onResize = (): void => {
    if (!gate() || !fx.wave) {
      park();
      return;
    }
    measure();
    wake();
  };

  window.addEventListener('resize', onResize);
  player.bus.on('state', wake);
  player.bus.on('trackChanged', wake);
  appBus.on('motion-flags', wake);
  if (watchEl !== null && watchAttrs.length > 0) {
    const observer = new MutationObserver(() => {
      if (!gate() || !fx.wave) {
        park();
        return;
      }
      measure();
      wake();
    });
    observer.observe(watchEl, { attributes: true, attributeFilter: watchAttrs });
  }
  if (profile.static) {
    const rootObserver = new MutationObserver(() => onResize());
    rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
  }
  measure();

  (window as unknown as Record<string, unknown>)[profile.handleKey] = {
    alive: (): boolean => alive,
    override: (bytes: Float32Array | null): void => {
      overrideData = bytes;
      wake();
    },
  };
}

export function mountHorizonWave(overlay: HTMLDivElement): void {
  mountWave(
    overlay,
    FULL,
    () => !overlay.hidden && overlay.classList.contains('art-focus'),
    overlay,
    ['class', 'hidden'],
  );
}

export function mountQuietWave(): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  if (overlay === null) return;
  mountWave(
    document.body,
    QUIET,
    () => overlay.hidden,
    overlay,
    ['hidden'],
  );
}
