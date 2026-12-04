const FALLBACK_HUES = [226, 172, 258];

export const MOON_ACCENT = { a: '#f0f2f6', b: '#d4d6e2', g: '#f0f2f6' } as const;

export function deriveHorizon(palette: readonly string[] | null, weights?: readonly number[]): { a: string; b: string; g: string } {
  const moonlit = { a: 'hsl(228 14% 17%)', b: 'hsl(228 12% 14%)', g: 'hsl(228 15% 27%)' };
  if (palette === null || palette.length === 0) {
    return moonlit;
  }
  const tones: Hsl[] = [];
  for (const entry of palette) {
    const converted = hexToHsl(entry);
    if (converted !== null) tones.push(converted);
  }
  const chromatic = selectTone(tones, weights);
  if (chromatic === null) {
    return moonlit;
  }
  let lightest = tones[0] as Hsl;
  for (const t of tones) {
    if (t.l > lightest.l) lightest = t;
  }
  const bTone = chromaOf(lightest) >= 5 ? lightest : chromatic;
  return {
    a: hsl(((chromatic.h + 360) % 360), Math.max(30, Math.min(chromatic.s * 0.9, 64)), 18),
    b: hsl(((bTone.h + 360) % 360), Math.max(26, Math.min(bTone.s * 0.6, 52)), 14),
    g: hsl(((chromatic.h + 360) % 360), 62, 26),
  };
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function hsl(h: number, s: number, l: number): string {
  return `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(l)}%)`;
}

export function fallbackPalette(seedText: string): string[] {
  const seed = hash(seedText);
  const baseHue = seed % 360;
  return FALLBACK_HUES.map((offset, i) => {
    const hue = (baseHue + offset * (i === 1 ? -1 : 1) + 360) % 360;
    const sat = 34 + ((seed >> (i * 3)) % 22);
    const light = i === 0 ? 46 : i === 1 ? 30 : 62;
    return hsl(hue, sat, light);
  });
}

export function deriveStage(palette: readonly string[] | null, weights?: readonly number[]): string {
  if (palette === null || palette.length === 0) {
    return '#04060d';
  }
  const tones: Hsl[] = [];
  for (const entry of palette) {
    const converted = hexToHsl(entry);
    if (converted !== null) tones.push(converted);
  }
  let dominant: Hsl | null = null;
  let bestWeight = -1;
  for (let i = 0; i < tones.length; i++) {
    const t = tones[i];
    if (t === undefined || chromaOf(t) <= 5) continue;
    const w = weights !== undefined && weights[i] !== undefined ? (weights[i] ?? 0) : Math.pow(0.7, i);
    if (w > bestWeight) {
      bestWeight = w;
      dominant = t;
    }
  }
  if (dominant === null) {
    return '#04060d';
  }
  const h = (dominant.h + 360) % 360;
  const s = Math.max(14, Math.min(dominant.s * 0.55, 38));
  return hsl(h, s, 10);
}

export function applyPalette(target: HTMLElement, palette: readonly string[]): void {
  target.style.setProperty('--p1', palette[0] ?? MOON_ACCENT.a);
  target.style.setProperty('--p2', palette[1] ?? MOON_ACCENT.b);
  target.style.setProperty('--p3', palette[2] ?? MOON_ACCENT.b);
}

interface Hsl {
  h: number;
  s: number;
  l: number;
}

function hexToHsl(hex: string): Hsl | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (m === null || m[1] === undefined) return null;
  const int = parseInt(m[1], 16);
  const r = ((int >> 16) & 255) / 255;
  const g = ((int >> 8) & 255) / 255;
  const b = (int & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return { h, s: s * 100, l: l * 100 };
}

export function applyLyricsInk(target: HTMLElement, palette: readonly string[] | null, weights?: readonly number[]): void {
  let line = 'hsl(228 21% 86% / 0.92)';
  let active = '#f6f6ff';
  let glow: string = MOON_ACCENT.a;

  const tones: Hsl[] = [];
  if (palette !== null && palette.length > 0) {
    for (const entry of palette) {
      const converted = hexToHsl(entry);
      if (converted !== null) tones.push(converted);
    }
  }
  const lightest = tones.reduce<Hsl | null>((best, t) => (best === null || t.l > best.l ? t : best), null);
  const chromatic = selectTone(tones, weights);

  if (lightest !== null && chromatic !== null) {
    const hue = (lightest.h + 360) % 360;
    const sat = Math.max(26, Math.min(lightest.s * 0.55, 48));
    line = `hsl(${hue.toFixed(0)} ${sat.toFixed(0)}% 88% / 0.92)`;
    active = `hsl(${hue.toFixed(0)} ${(sat * 0.65).toFixed(0)}% 96%)`;
    glow = `hsl(${((chromatic.h + 360) % 360).toFixed(0)} 70% 74%)`;
  }

  target.style.setProperty('--lyric-line', line);
  target.style.setProperty('--lyric-active', active);
  target.style.setProperty('--lyric-glow', glow);
}

function chromaOf(t: Hsl): number {
  return (1 - Math.abs((t.l / 100) * 2 - 1)) * t.s;
}

function weightPrior(i: number, weights: readonly number[] | undefined): number {
  if (weights === undefined || weights.length === 0) return Math.pow(0.7, i);
  const w = weights[i];
  if (w === undefined || w <= 0) return 0;
  return Math.sqrt(Math.min(1, w));
}

function selectTone(tones: Hsl[], weights?: readonly number[]): Hsl | null {
  let best: Hsl | null = null;
  let bestScore = 0;
  for (let i = 0; i < tones.length; i++) {
    const t = tones[i];
    if (t === undefined) continue;
    const chroma = chromaOf(t);
    if (chroma <= 5) continue;
    const score = chroma * weightPrior(i, weights);
    if (score > bestScore) {
      bestScore = score;
      best = t;
    }
  }
  return best;
}

const MOONLIGHT_WASH = 'hsl(233 40% 19%)';

export function deriveRowWash(palette: readonly string[] | null, weights?: readonly number[]): string | null {
  if (palette === null || palette.length === 0) return null;
  const tones: Hsl[] = [];
  for (const entry of palette) {
    const converted = hexToHsl(entry);
    if (converted !== null) tones.push(converted);
  }
  const chromatic = selectTone(tones, weights);
  if (chromatic === null) return MOONLIGHT_WASH;
  const hue = (chromatic.h + 360) % 360;
  const sat = Math.max(24, Math.min(chromatic.s * 0.72, 48));
  return hsl(hue, sat, 17);
}

export function deriveAccent(palette: readonly string[] | null, weights?: readonly number[]): { a: string; b: string; g: string } {
  if (palette === null || palette.length === 0) {
    return { ...MOON_ACCENT };
  }
  const tones: Hsl[] = [];
  for (const entry of palette) {
    const converted = hexToHsl(entry);
    if (converted !== null) tones.push(converted);
  }
  if (tones.length === 0) {
    return { ...MOON_ACCENT };
  }
  let lightest = tones[0] as Hsl | undefined;
  for (const t of tones) {
    if (lightest === undefined || t.l > lightest.l) lightest = t;
  }
  const chromatic = selectTone(tones, weights);
  if (chromatic === null) {
    return { ...MOON_ACCENT };
  }
  const hue = ((chromatic.h + 360) % 360).toFixed(0);
  const deepSat = Math.max(30, Math.min(chromatic.s * 0.85, 68));
  const a = `hsl(${hue} ${deepSat}% ${Math.max(30, Math.min(chromatic.l * 0.7 + 12, 58)).toFixed(0)}%)`;
  const b =
    lightest !== undefined
      ? `hsl(${((lightest.h + 360) % 360).toFixed(0)} ${Math.max(28, Math.min(lightest.s * 0.7, 62)).toFixed(
          0,
        )}% ${Math.max(66, Math.min(lightest.l + 8, 84)).toFixed(0)}%)`
      : MOON_ACCENT.b;
  const g = `hsl(${hue} 70% 68%)`;
  return { a, b, g };
}
