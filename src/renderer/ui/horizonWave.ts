import { fx } from '../core/fx';
import { appBus } from '../core/appBus';
import { player } from '../core/player';

const RULER_ABOVE_BOTTOM = 62;
const CANVAS_BOTTOM_GAP = 56;
const BIN_LO = 2;
const BIN_HI = 340;
const COLOR_READ_MS = 90;
const COLOR_WATCH_MS = 900;
const RISE_EASE = 6.0;
const FALL_EASE = 3.6;
const TARGET_MS = 33;
const DECAY_RATE = 7;
const MAX_FALL_PER_SEC = 2.5;
const LAND_EPS = 0.02;
const DB_FLOOR = -75;
const DB_CEIL = -12;
const SOFT_FLOOR = DB_FLOOR - 12;
const INV_DB_SPAN = 1 / (DB_CEIL - SOFT_FLOOR);
const EAR_WEIGHT = 0.45;
const FILL_ALPHA = 0.64;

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
}

const FULL: WaveProfile = { id: 'horizon-wave', handleKey: '__horizonWave', peakShare: 0.085, peakMin: 52 };

interface WaveColors {
  glow: [number, number, number];
  base: [number, number, number];
}

const DEFAULT_COLORS: WaveColors = { glow: [96, 114, 162], base: [70, 80, 108] };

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

function readColors(): WaveColors {
  const cs = getComputedStyle(document.documentElement);
  const glow = parseColor(cs.getPropertyValue('--hz-glow'));
  const base = parseColor(cs.getPropertyValue('--hz-a'));
  return {
    glow: glow ?? DEFAULT_COLORS.glow,
    base: base ?? DEFAULT_COLORS.base,
  };
}

function colorSig(c: WaveColors, rulerY: number, peakPx: number): string {
  return `${Math.round(c.glow[0])},${Math.round(c.glow[1])},${Math.round(c.glow[2])}|${Math.round(c.base[0])},${Math.round(c.base[1])},${Math.round(c.base[2])}|${rulerY}|${peakPx}`;
}

function mountWave(
  host: HTMLElement,
  profile: WaveProfile,
  gate: () => boolean,
  watchEl: Element | null,
  watchAttrs: string[],
  isSettling: () => boolean = () => false,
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
  let lutCols = 0;
  let lutBinHz = 0;
  let binLo = new Int32Array(0);
  let binHi = new Int32Array(0);
  let binInvCount = new Float32Array(0);
  let binEarOffset = new Float32Array(0);
  let cssW = 0;
  let cssH = 0;
  let peakPx = 0;
  let rulerY = 0;
  let colors: WaveColors = DEFAULT_COLORS;
  let cachedPaintSig = '';
  let cachedPoolFill = rgba(towardWhite(DEFAULT_COLORS.glow, 0.38), FILL_ALPHA);
  let cachedGrad: CanvasGradient | null = null;
  let lastColorRead = 0;
  let colorWatchUntil = 0;
  let lastTargetRead = 0;
  let raf = 0;
  let alive = false;
  let lastNow = 0;
  let overrideData: Float32Array | null = null;

  const rebuildPaintCache = (): void => {
    const sig = colorSig(colors, rulerY, peakPx);
    if (sig === cachedPaintSig && cachedGrad !== null) return;
    cachedPaintSig = sig;
    cachedPoolFill = rgba(towardWhite(colors.glow, 0.38), FILL_ALPHA);
    const grad = ctx.createLinearGradient(0, rulerY, 0, rulerY - peakPx);
    grad.addColorStop(0, cachedPoolFill);
    grad.addColorStop(0.5, rgba(colors.glow, FILL_ALPHA));
    grad.addColorStop(0.75, rgba(colors.base, FILL_ALPHA));
    grad.addColorStop(1, rgba(colors.base, FILL_ALPHA));
    cachedGrad = grad;
  };

  const ensureBinLut = (binHz: number): void => {
    if (cols === lutCols && binHz === lutBinHz) return;
    lutCols = cols;
    lutBinHz = binHz;
    binLo = new Int32Array(cols);
    binHi = new Int32Array(cols);
    binInvCount = new Float32Array(cols);
    binEarOffset = new Float32Array(cols);
    const rawMax = Math.max(1, cols - 1);
    const ratio = BIN_HI / BIN_LO;
    for (let i = 0; i < cols; i += 1) {
      const c = BIN_LO * Math.pow(ratio, i / rawMax);
      const halfW = Math.max(0.5, c * 0.04);
      const lo = Math.max(BIN_LO, Math.floor(c - halfW));
      const hi = Math.min(BIN_HI, Math.max(lo + 1, Math.ceil(c + halfW)));
      binLo[i] = lo;
      binHi[i] = hi;
      binInvCount[i] = 1 / (hi - lo + 1);
      const centerBin = (lo + hi) * 0.5;
      binEarOffset[i] = aWeightDb(centerBin * binHz) * EAR_WEIGHT - SOFT_FLOOR;
    }
  };

  const touchColors = (): void => {
    const now = performance.now();
    colorWatchUntil = now + COLOR_WATCH_MS;
    lastColorRead = 0;
  };

  const measure = (): void => {
    const dpr = window.devicePixelRatio || 1;
    cssW = host.clientWidth;
    peakPx = Math.max(profile.peakMin, Math.round(window.innerHeight * profile.peakShare));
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
      lutCols = 0;
    }
    cachedPaintSig = '';
    rebuildPaintCache();
  };

  const paintPool = (): void => {
    ctx.fillStyle = cachedPoolFill;
    ctx.fillRect(0, rulerY, cssW, 1);
  };

  const paintResting = (): void => {
    ctx.clearRect(0, 0, cssW, cssH);
    paintPool();
  };

  const paintRidge = (): void => {
    ctx.clearRect(0, 0, cssW, cssH);
    paintPool();
    ctx.fillStyle = cachedGrad ?? cachedPoolFill;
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
    if (!gate() || !fx.wave || document.hidden) {
      ctx.clearRect(0, 0, cssW, cssH);
      alive = false;
      raf = 0;
      return;
    }
    const dt = Math.min(1.0, Math.max(0.001, (now - lastNow) / 1000));
    lastNow = now;
    if (lastColorRead === 0 || (now <= colorWatchUntil && now - lastColorRead > COLOR_READ_MS)) {
      colors = readColors();
      rebuildPaintCache();
      lastColorRead = now;
    }
    const drop = isSettling();
    const playing = player.playing && !drop;
    if (playing && now - lastTargetRead >= TARGET_MS) {
      lastTargetRead = now;
      const spectrum = overrideData !== null ? { data: overrideData, binHz: 23.4 } : player.floatSpectrum();
      if (spectrum !== null) {
        const data = spectrum.data;
        ensureBinLut(spectrum.binHz);
        for (let i = 0; i < cols; i++) {
          const lo = binLo[i]!;
          const hi = binHi[i]!;
          let peakDb = -200;
          let sumDb = 0;
          for (let b = lo; b <= hi; b++) {
            const v = data[b] ?? -200;
            if (v > peakDb) peakDb = v;
            sumDb += v;
          }
          const avgDb = sumDb * binInvCount[i]!;
          const bandDb = peakDb * 0.45 + avgDb * 0.55;
          const raw = (bandDb + binEarOffset[i]!) * INV_DB_SPAN;
          const clamped = raw <= 0 ? 0 : raw >= 1 ? 1 : raw;
          blurred[i] = Math.pow(clamped, 1.6);
        }
        for (let i = 0; i < cols; i++) {
          const w1 = blurred[i > 0 ? i - 1 : 0] ?? 0;
          const w2 = blurred[i] ?? 0;
          const w3 = blurred[i + 1 < cols ? i + 1 : cols - 1] ?? 0;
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
      const decay = drop ? DECAY_RATE * 3.0 : DECAY_RATE;
      const maxFall = drop ? MAX_FALL_PER_SEC * 2.8 : MAX_FALL_PER_SEC;
      for (let i = 0; i < cols; i++) {
        const h = heights[i] ?? 0;
        const fall = Math.min(decay * h, maxFall) * dt;
        const next = h - fall > LAND_EPS ? h - fall : 0;
        heights[i] = next;
        if (next > maxH) maxH = next;
      }
    }
    if (!playing && maxH <= 0) {
      if (drop) ctx.clearRect(0, 0, cssW, cssH);
      else paintResting();
      alive = false;
      raf = 0;
      return;
    }
    paintRidge();
    raf = requestAnimationFrame(tick);
  };

  const wake = (): void => {
    touchColors();
    if (alive) return;
    if (!gate() || !fx.wave || document.hidden) return;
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
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) park();
    else wake();
  });
  player.bus.on('state', wake);
  player.bus.on('trackChanged', wake);
  appBus.on('track-selected', wake);
  appBus.on('motion-flags', wake);
  if (watchEl !== null && watchAttrs.length > 0) {
    const observer = new MutationObserver(() => {
      if (!gate() || !fx.wave) {
        park();
        return;
      }
      if (!isSettling()) {
        measure();
        wake();
      }
    });
    observer.observe(watchEl, { attributes: true, attributeFilter: watchAttrs });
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
    () => !overlay.hidden,
    overlay,
    ['class', 'hidden'],
    () =>
      overlay.classList.contains('lyrics-mode') ||
      overlay.classList.contains('to-artist') ||
      overlay.classList.contains('to-shelf') ||
      overlay.classList.contains('to-queue') ||
      overlay.classList.contains('summon-handoff-chrome') ||
      overlay.classList.contains('lyrics-exit'),
  );
}
