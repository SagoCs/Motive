export interface SkyOptions {
  count?: number;
  seed?: number;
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
