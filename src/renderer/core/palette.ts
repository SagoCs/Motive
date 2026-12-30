const FALLBACK_HUES = [226, 172, 258];

export const MOON_ACCENT = { a: '#f2f2f2', b: '#d4d4d4', g: '#f2f2f2' } as const;

const LYRIC_HOVER_LIGHT = 72;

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

export interface ArtistRoomPalette {
  stage: string;
  ring: string;
  glow: string;
  ledger: string;
  spineMuted: string;
  spineHover: string;
  cardFace: string;
  cardInk: string;
}

function hueDistance(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function parseTones(palette: readonly string[] | null): Hsl[] {
  if (palette === null || palette.length === 0) return [];
  const tones: Hsl[] = [];
  for (const entry of palette) {
    const converted = hexToHsl(entry);
    if (converted !== null) tones.push(converted);
  }
  return tones;
}

function dominantEntry(tones: Hsl[], weights?: readonly number[]): { tone: Hsl; weight: number } | null {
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
  return dominant !== null ? { tone: dominant, weight: Math.max(bestWeight, 0.0001) } : null;
}

function secondaryTone(tones: Hsl[], weights: readonly number[] | undefined, dominant: { tone: Hsl; weight: number }): Hsl | null {
  let best: Hsl | null = null;
  let bestWeight = -1;
  const normalMin = dominant.weight * 0.06;
  const vividMin = dominant.weight * 0.018;
  for (let i = 0; i < tones.length; i++) {
    const t = tones[i];
    if (t === undefined) continue;
    const chroma = chromaOf(t);
    if (chroma <= 8) continue;
    if (hueDistance(t.h, dominant.tone.h) < 50) continue;
    const w = weights !== undefined && weights[i] !== undefined ? (weights[i] ?? 0) : Math.pow(0.7, i);
    const isVivid = chroma >= 28 && t.s >= 45;
    if (w < (isVivid ? vividMin : normalMin)) continue;
    if (w > bestWeight) {
      bestWeight = w;
      best = t;
    }
  }
  return best;
}

function dominantTone(palette: readonly string[] | null, weights?: readonly number[]): Hsl | null {
  const hit = dominantEntry(parseTones(palette), weights);
  return hit !== null ? hit.tone : null;
}

function stageFromDominant(dominant: Hsl | null): string {
  if (dominant === null) return 'hsl(0 0% 13%)';
  const h = (dominant.h + 360) % 360;
  const stageSat = Math.min(dominant.s * 0.62, 42);
  return hsl(h, stageSat, 18);
}

export function deriveArtistRoom(
  palette: readonly string[] | null,
  weights?: readonly number[],
): ArtistRoomPalette {
  const accent = deriveSecondaryAccent(palette, weights);
  const dominant = dominantTone(palette, weights);
  const stage = stageFromDominant(dominant);
  if (dominant === null) {
    return {
      stage,
      ring: accent.a,
      glow: accent.g,
      ledger: accent.b,
      spineMuted: 'hsl(0 0% 22%)',
      spineHover: 'hsl(0 0% 30%)',
      cardFace: 'hsl(0 0% 27%)',
      cardInk: 'hsl(0 0% 92%)',
    };
  }
  const h = (dominant.h + 360) % 360;
  const mutedSat = Math.min(dominant.s * 0.65, 50);
  const hoverSat = Math.min(dominant.s * 0.85, 72);
  const cardSat = Math.min(dominant.s * 0.82, 68);
  const inkSat = Math.min(dominant.s * 0.9, 86);
  const cardLight = dominant.s < 20 ? 30 : 40;
  return {
    stage,
    ring: accent.a,
    glow: accent.g,
    ledger: accent.b,
    spineMuted: hsl(h, mutedSat, 31),
    spineHover: hsl(h, hoverSat, 38),
    cardFace: hsl(h, cardSat, cardLight),
    cardInk: hsl(h, inkSat, 89),
  };
}

export function deriveStage(palette: readonly string[] | null, weights?: readonly number[]): string {
  return stageFromDominant(dominantTone(palette, weights));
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
  let line = 'hsl(0 0% 86% / 0.72)';
  let active = '#ffffff';
  let glow: string = MOON_ACCENT.a;

  const tones = parseTones(palette);
  const lightest = tones.reduce<Hsl | null>((best, t) => (best === null || t.l > best.l ? t : best), null);
  const dom = dominantEntry(tones, weights);
  const sec = dom !== null ? secondaryTone(tones, weights, dom) : null;
  const highlight = sec ?? dom?.tone ?? selectTone(tones, weights);

  if (lightest !== null && highlight !== null) {
    const hue = (lightest.h + 360) % 360;
    const lineSat = Math.max(18, Math.min(lightest.s * 0.4, 34));
    const activeHue = (highlight.h + 360) % 360;
    const activeSat = Math.max(54, Math.min(highlight.s * 0.9, 78));
    line = `hsl(${hue.toFixed(0)} ${lineSat.toFixed(0)}% 88% / 0.72)`;
    active = `hsl(${activeHue.toFixed(0)} ${activeSat.toFixed(0)}% 78%)`;
    glow = `hsl(${activeHue.toFixed(0)} 76% 72%)`;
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

export function hasDistinctSecondary(palette: readonly string[] | null, weights?: readonly number[]): boolean {
  const tones = parseTones(palette);
  const dom = dominantEntry(tones, weights);
  if (dom === null) return false;
  return secondaryTone(tones, weights, dom) !== null;
}

export function deriveSecondaryAccent(palette: readonly string[] | null, weights?: readonly number[]): { a: string; b: string; g: string } {
  const tones = parseTones(palette);
  const dom = dominantEntry(tones, weights);
  const pick = dom !== null ? (secondaryTone(tones, weights, dom) ?? dom.tone) : null;
  if (pick === null) return { ...MOON_ACCENT };
  const hue = ((pick.h + 360) % 360).toFixed(0);
  const deepSat = Math.max(38, Math.min(pick.s * 0.88, 74));
  const brightSat = Math.max(46, Math.min(pick.s * 0.88, 78));
  return {
    a: `hsl(${hue} ${deepSat.toFixed(0)}% ${Math.max(36, Math.min(pick.l * 0.7 + 16, 62)).toFixed(0)}%)`,
    b: `hsl(${hue} ${brightSat.toFixed(0)}% 76%)`,
    g: `hsl(${hue} 74% 68%)`,
  };
}

export function deriveSecondaryHorizon(palette: readonly string[] | null, weights?: readonly number[]): { a: string; b: string; g: string; hover: string } {
  const moonlit = { a: 'hsl(0 0% 34%)', b: 'hsl(0 0% 26%)', g: 'hsl(0 0% 54%)', hover: 'hsl(0 0% 76%)' };
  const tones = parseTones(palette);
  const dom = dominantEntry(tones, weights);
  const pick = dom !== null ? (secondaryTone(tones, weights, dom) ?? dom.tone) : null;
  if (pick === null) return moonlit;
  const hue = (pick.h + 360) % 360;
  return {
    a: hsl(hue, Math.max(44, Math.min(pick.s * 0.92, 76)), 40),
    b: hsl(hue, Math.max(34, Math.min(pick.s * 0.7, 60)), 32),
    g: hsl(hue, Math.max(60, Math.min(pick.s * 0.95, 80)), 56),
    hover: hsl(hue, Math.max(46, Math.min(pick.s * 0.95, 76)), LYRIC_HOVER_LIGHT),
  };
}

export interface ShelfAmbientPalette {
  bg: string;
  halo: string;
  ink: string;
  glow: string;
}

export function deriveShelfAmbient(palette: readonly string[] | null, weights?: readonly number[]): ShelfAmbientPalette {
  const dom = dominantTone(palette, weights);
  if (dom === null) {
    return {
      bg: 'hsl(0 0% 9%)',
      halo: 'hsl(0 0% 24%)',
      ink: '#f2f2f2',
      glow: '#f2f2f2',
    };
  }
  const h = (dom.h + 360) % 360;
  const bgSat = Math.max(20, Math.min(dom.s * 0.58, 44));
  const haloSat = Math.max(30, Math.min(dom.s * 0.72, 60));
  const inkSat = Math.max(48, Math.min(dom.s * 0.85, 80));
  return {
    bg: hsl(h, bgSat, 11),
    halo: hsl(h, haloSat, 30),
    ink: hsl(h, inkSat, 76),
    glow: hsl(h, 74, 66),
  };
}
