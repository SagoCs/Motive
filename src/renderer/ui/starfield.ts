// The seeded sky — one grammar shared with the topbar's hand-placed field:
// <i> wrappers wander, <b> inners twinkle, .star marks a four-point spark.
// The same seed is the same sky every time — the lockup's signature carried
// into the app. Stars live in the voids: thresholds and emptiness, never
// over content.

export interface SkyOptions {
  count?: number;
  seed?: number;
  // the calm center: an ellipse (fractions of the field) that no star enters,
  // so the words keep their air
  exclude?: { x: number; y: number; rx: number; ry: number };
}

const mulberry32 = (seed: number): (() => number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export function starfieldVars(rand: () => number): string {
  return (
    `--x: ${(rand() * 100).toFixed(2)}%; --y: ${(rand() * 100).toFixed(2)}%; ` +
    `--wx: ${(2 + rand() * 11).toFixed(1)}px; --wy: ${(2 + rand() * 8).toFixed(1)}px; ` +
    `--wd: ${(36 + rand() * 52).toFixed(0)}s; --d: ${(-rand() * 12).toFixed(1)}s`
  );
}

export function buildStarfield(opts: SkyOptions = {}): HTMLDivElement {
  const count = opts.count ?? 30;
  const rand = mulberry32(opts.seed ?? 20261012);
  const ex = opts.exclude;
  const field = document.createElement('div');
  field.className = 'starfield';
  field.setAttribute('aria-hidden', 'true');
  let placed = 0;
  let guard = 0;
  while (placed < count && guard < count * 40) {
    guard++;
    const x = rand() * 100;
    const y = rand() * 100;
    if (ex !== undefined) {
      const dx = (x - ex.x) / ex.rx;
      const dy = (y - ex.y) / ex.ry;
      if (dx * dx + dy * dy < 1) continue;
    }
    placed++;
    const star = document.createElement('i');
    star.setAttribute('style', starfieldVars(rand));
    const b = document.createElement('b');
    if (placed % 6 === 2) b.className = 'star';
    star.append(b);
    field.append(star);
  }
  return field;
}

// ambient dust for the EMPTY PLACES: ~25 motes clustered near the void words,
// drifting in small slow loops — the space before a thing exists, made visible
export function buildVoidDust(count = 25): HTMLDivElement {
  const rand = mulberry32(20261012);
  const host = document.createElement('div');
  host.className = 'void-dust';
  host.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < count; i++) {
    const dot = document.createElement('span');
    dot.style.left = `${(18 + rand() * 64).toFixed(1)}%`;
    dot.style.top = `${(36 + rand() * 28).toFixed(1)}%`;
    dot.style.setProperty('--dx', `${(rand() * 16 - 8).toFixed(1)}px`);
    dot.style.setProperty('--dy', `${(rand() * 14 - 7).toFixed(1)}px`);
    dot.style.setProperty('--dd', `${(7 + rand() * 6).toFixed(1)}s`);
    dot.style.setProperty('--d2', `${(4.5 + rand() * 4).toFixed(1)}s`);
    dot.style.setProperty('--do', `${(0.18 + rand() * 0.28).toFixed(2)}`);
    dot.style.animationDelay = `${(-rand() * 12).toFixed(1)}s`;
    host.append(dot);
  }
  return host;
}
