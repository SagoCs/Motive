import { deriveAccent, deriveHorizon, deriveStage } from './palette';

type AccentSet = { a: string; b: string; g: string };

type Ink = { h: number; s: number; l: number; a: number };

const MELT_MS = 700;

let base: AccentSet | null = null;
let horizonBase: AccentSet = deriveHorizon(null);
let stageBase: string = deriveStage(null);
let selection: { set: AccentSet; floor: AccentSet; stage: string } | null = null;
let fullscreenLocked = false;
let inkFrom: Ink | null = null;
let inkTo: Ink | null = null;
let inkStart = -1;
let inkTargetRaw = '';

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

const rgbToInk = (r: number, g: number, b: number): Ink => {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: l * 100, a: 1 };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
  else if (max === gn) h = ((bn - rn) / d + 2) * 60;
  else h = ((rn - gn) / d + 4) * 60;
  return { h, s: s * 100, l: l * 100, a: 1 };
};

const parseInk = (raw: string): Ink | null => {
  const v = raw.trim();
  const hex = /^#([0-9a-fA-F]{6})$/.exec(v);
  if (hex !== null) {
    const n = parseInt(hex[1] ?? '', 16);
    return rgbToInk((n >> 16) & 255, (n >> 8) & 255, n & 255);
  }
  const m = /^hsl\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%(?:\s*\/\s*([\d.]+))?\s*\)$/.exec(v);
  if (m !== null) {
    return {
      h: parseFloat(m[1] ?? '0'),
      s: parseFloat(m[2] ?? '0'),
      l: parseFloat(m[3] ?? '0'),
      a: m[4] !== undefined ? parseFloat(m[4]) : 1,
    };
  }
  return null;
};

const mixInk = (from: Ink, to: Ink, t: number): Ink => {
  let dh = to.h - from.h;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  return {
    h: (from.h + dh * t + 360) % 360,
    s: from.s + (to.s - from.s) * t,
    l: from.l + (to.l - from.l) * t,
    a: from.a + (to.a - from.a) * t,
  };
};

const bezierEase = (t: number): number => {
  const x1 = 0.25;
  const y1 = 0.1;
  const x2 = 0.25;
  const y2 = 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (u: number): number => ((ax * u + bx) * u + cx) * u;
  const sampleY = (u: number): number => ((ay * u + by) * u + cy) * u;
  const sampleDX = (u: number): number => (3 * ax * u + 2 * bx) * u + cx;
  let u = t;
  for (let i = 0; i < 8; i++) {
    const x = sampleX(u) - t;
    if (Math.abs(x) < 1e-5) break;
    const d = sampleDX(u);
    if (Math.abs(d) < 1e-6) break;
    u -= x / d;
  }
  return sampleY(clamp01(u));
};

const inkToString = (c: Ink): string => {
  const h = Math.round(c.h * 100) / 100;
  const s = Math.round(c.s * 100) / 100;
  const l = Math.round(c.l * 100) / 100;
  if (c.a >= 1) return `hsl(${h} ${s}% ${l}%)`;
  return `hsl(${h} ${s}% ${l}% / ${Math.round(c.a * 1000) / 1000})`;
};

const currentInk = (): Ink | null => {
  if (inkTo === null) return null;
  if (inkFrom === null || inkStart < 0) return inkTo;
  const t = (performance.now() - inkStart) / MELT_MS;
  if (t >= 1) return inkTo;
  if (t <= 0) return inkFrom;
  return mixInk(inkFrom, inkTo, bezierEase(t));
};

function apply(set: AccentSet, floor: AccentSet, stage: string): void {
  const style = document.documentElement.style;
  style.setProperty('--acc-a', set.a);
  style.setProperty('--acc-b', set.b);
  style.setProperty('--acc-glow', set.g);
  style.setProperty('--star-ink', set.a);
  style.setProperty('--acc-grad-a', set.a);
  style.setProperty('--acc-grad-b', set.b);
  style.setProperty('--acc-grad-glow', set.g);
  style.setProperty('--hz-a', floor.a);
  style.setProperty('--hz-b', floor.b);
  style.setProperty('--hz-glow', floor.g);
  style.setProperty('--stage', stage);
  const to = parseInk(set.a);
  if (to !== null && set.a !== inkTargetRaw) {
    const from = currentInk();
    if (from === null) {
      inkFrom = null;
      inkTo = to;
      inkStart = -1;
    } else {
      inkFrom = from;
      inkTo = to;
      inkStart = performance.now();
    }
    inkTargetRaw = set.a;
  }
}

export const uiTheme = {
  setBase(palette: readonly string[] | null, weights?: readonly number[]): void {
    base = deriveAccent(palette, weights);
    horizonBase = deriveHorizon(palette, weights);
    stageBase = deriveStage(palette, weights);
    apply(base, horizonBase, stageBase);
  },
  pushPreview(palette: readonly string[] | null, weights?: readonly number[]): void {
    if (fullscreenLocked) return;
    apply(deriveAccent(palette, weights), deriveHorizon(palette, weights), deriveStage(palette, weights));
  },
  popPreview(): void {
    if (fullscreenLocked) return;
    if (selection !== null) apply(selection.set, selection.floor, selection.stage);
    else apply(base ?? deriveAccent(null), horizonBase, stageBase);
  },
  pushSelection(palette: readonly string[] | null, weights?: readonly number[]): void {
    selection = {
      set: deriveAccent(palette, weights),
      floor: deriveHorizon(palette, weights),
      stage: deriveStage(palette, weights),
    };
    if (!fullscreenLocked) apply(selection.set, selection.floor, selection.stage);
  },
  popSelection(): void {
    selection = null;
    if (!fullscreenLocked) apply(base ?? deriveAccent(null), horizonBase, stageBase);
  },
  setFullscreenLock(locked: boolean): void {
    fullscreenLocked = locked;
    if (locked || selection === null) apply(base ?? deriveAccent(null), horizonBase, stageBase);
    else apply(selection.set, selection.floor, selection.stage);
  },
  accentInk(): string {
    const c = currentInk();
    if (c !== null) return inkToString(c);
    return inkTargetRaw !== '' ? inkTargetRaw : '#f0f2f6';
  },
};
