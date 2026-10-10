export interface RiverV2Entry {
  id: string;
  title: string;
  meta: string[];
  art: string | null;
  artThumb?: string | null;
  tone?: string | null;
  ghost?: boolean;
}

export interface RiverV2Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RiverV2Layout {
  visibleCount: number;
  depth: number;
  ring: boolean;
  smallSetPin: boolean;
  reorder: boolean;
  reorderSpan: { first: number; last: number } | null;
  plainEnds: boolean;
  tableSlots?: number;
  warmBand?: boolean;
}

export interface RiverV2Handle {
  mount(region: RiverV2Region, dpr: number, rootId?: string): void;
  setRegion(region: RiverV2Region, dpr?: number): void;
  setEntries(entries: RiverV2Entry[], anchor?: number): void;
  scrollTo(index: number): void;
  glideTo(index: number, durationMs?: number, onArrived?: () => void): void;
  scrollPosition(): number;
  setLayout(layout: Partial<RiverV2Layout>): void;
  layoutOptions(): { ring: boolean; smallSetPin: boolean; plainEnds: boolean };
  setVisible(visible: boolean): void;
  park(): void;
  unpark(): void;
  onHome(cb: () => void): void;
  onEntryActivated(cb: (id: string) => void): void;
  onEntryContext(cb: (id: string, card: HTMLDivElement) => void): void;
    onEntryReordered(cb: (from: number, gap: number) => void): void;
    onSettle(cb: () => void): void;
  setCommitted(id: string | null): void;
  setDimSpan(first: number, last: number | null, bounds?: boolean): void;
  step(dir: 1 | -1, repeat?: boolean): void;
  stepHold(dir: 1 | -1): void;
  stepRelease(): void;
  centerId(): string | null;
  entryRect(id: string): DOMRect | null;
  hideEntry(id: string): void;
  __drag(): { reorder: boolean; grab: boolean; index: number; gap: number; pointerY: number; ownCenter: number; regionY: number; pureYs: number[] };
  destroy(): void;
}

interface Slab {
  el: HTMLDivElement;
  id: string;
  sig: string;
  index: number;
  ghost: boolean;
  ghostMix: number;
  hidden: boolean;
  pureY: number;
  shift: number;
  lastY: number;
  lastScale: number;
  lastTilt: number;
  lastOpacity: number;
  lastZ: number;
  lastVis: string;
}

const DEFAULT_VISIBLE_COUNT = 7;
const DEFAULT_DEPTH = 1.4;
const SLOT_USE = 0.88;
const CARD_ASPECT = 3.7;
const CARD_WIDTH_SHARE = 0.72;
const MIN_CARD_H = 56;
const MIN_PERSPECTIVE = 600;
const LENS_WIDTH = 1.2;
const LENS_STRENGTH = 0.5;
const CONTEXT_MIN_RATIO = 0.55;
const TABLE_STEP = 0.05;
const TABLE_MAX = 16;
const SPAN_CURVE_FLOOR = 0.25;
const SPAN_REACH_SONGS = 0.6;
const STEP_CHAIN_MS = 240;
const STEP_TAP_MS = 420;
const STEP_HOLD_SPEED = 6;
const STEP_HOLD_WATCHDOG_MS = 250;
const WHEEL_GAIN = 2.8;
const WHEEL_MAX = 13000;
const DECAY = 3.1;
const CRAWL = 5;
const SETTLE_VELOCITY = 260;
const DT_MAX = 50;
const DRAG_DEAD = 8;
const AUTO_SCROLL_SPEED = 3.5;
const EDGE_SCROLL_PX = 64;
const SETTLE_MS = 480;
const WARM_DELAY_MS = 250;
const WARM_BAND_PX = 80;
const SHIFT_RATE = 12;
const DEPART_MS = 280;
const ARRIVE_MS = 360;
const PIN_MAX = 5;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const sigOf = (entry: RiverV2Entry): string =>
  `${entry.title}\u0000${entry.meta.join('\u0001')}\u0001${entry.tone ?? ''}\u0001${entry.ghost === true ? 'g' : ''}\u0001${entry.art ?? ''}\u0001${entry.artThumb ?? ''}`;

export function createRiverV2(): RiverV2Handle {
  let root: HTMLDivElement | null = null;
  let world: HTMLDivElement | null = null;
  let voidEl: HTMLDivElement | null = null;
  let slabs: Slab[] = [];
  let region: RiverV2Region = { x: 0, y: 0, width: 0, height: 0 };
  let dpr = 1;
  let visibleCount = DEFAULT_VISIBLE_COUNT;
  let depth = DEFAULT_DEPTH;
  let ring = false;
  let smallSetPin = true;
  let plainEnds = false;
let tableSlots = TABLE_MAX;
  let warmEnabled = true;
  let pxStep = 1;
  let slotH = 100;
  let cardW = 0;
  let cardH = 0;
  let centerX = 0;
  let centerY = 0;
  let fadeRange = 100;
  let position = 0;
  let velocity = 0;
  let gliding = false;
  let glideArrivedCb: (() => void) | null = null;
  let glideFrom = 0;
  let glideDelta = 0;
  let glideStart = 0;
  let glideDuration = 700;
  let raf = 0;
  let parked = false;
  let last = 0;
  let shown = false;
  let suppressDbl = 0;
  let homeCb: (() => void) | null = null;
  let entryCb: ((id: string) => void) | null = null;
  let contextCb: ((id: string, card: HTMLDivElement) => void) | null = null;
  let committedId: string | null = null;
  let dimSpan: { first: number; last: number; bounds: boolean } | null = null;
  let reorder = false;
  let reorderSpan: { first: number; last: number } | null = null;
  let reorderCb: ((from: number, gap: number) => void) | null = null;
  let settleCb: (() => void) | null = null;
  let settled = true;
  let grab: {
    index: number;
    pointerY: number;
    ownCenter: number;
    gap: number;
    dir: 1 | -1;
    mode: 'drag' | 'settle';
    target: number;
    settleStart: number;
    committed: boolean;
  } | null = null;
  let grabAuto = 0;
  let lastLayoutAt = 0;
  let shiftsAlive = false;
  let ghostAlive = false;
  let holdDir = 0;
  let lastHoldAt = 0;
  let curve = 0.75;
  let tiltMax = 52;
  let fadeHold = 0.6;
  let lensAmt = 0;
  let lensQ = 1 / (LENS_WIDTH * LENS_WIDTH);
  let depthTable: number[] = [0];
  let depthTableFlat: number[] = [0];
  let warmTimer = 0;
  let warmRaf = 0;
  let warmQueue: HTMLImageElement[] = [];
  const warmedImgs = new WeakSet<HTMLImageElement>();
  let culled: Slab[] = [];

  const maxIndex = (): number => Math.max(0, slabs.length - 1);

  const dimFence = (): { first: number; last: number } | null =>
    dimSpan !== null && dimSpan.bounds ? dimSpan : null;

  const wrapDist = (d: number, n: number): number => d - Math.round(d / n) * n;

  const wrapped = (): boolean => ring && dimFence() === null && (slabs.length > PIN_MAX || !smallSetPin);

  const clampPos = (value: number): number => {
    const fence = dimFence();
    if (fence !== null) return clamp(value, fence.first, fence.last);
    if (wrapped()) return value;
    return clamp(value, 0, maxIndex());
  };

  const anchorOf = (): number => {
    const count = slabs.length;
    if (count === 0) return 0;
    if (wrapped()) return (((position % count) + count) % count);
    // Pinned small sets center on a REAL card — a fractional anchor for even counts
    // aims at the gap between cards (the dead-center corner: Enter dead, fan lopsided).
    if (count <= visibleCount && smallSetPin) return Math.round((count - 1) / 2);
    return clamp(position, 0, maxIndex());
  };

  const depthAt = (table: number[], dist: number): number => {
    const cover = (table.length - 1) * TABLE_STEP;
    if (dist > cover) return fadeRange * 2;
    const pos = dist / TABLE_STEP;
    const idx = Math.floor(pos);
    const lastIdx = table.length - 1;
    if (idx >= lastIdx) return table[lastIdx] ?? 0;
    const frac = pos - idx;
    const a = table[idx] ?? 0;
    const b = table[idx + 1] ?? 0;
    return a + (b - a) * frac;
  };

  const layout = (): void => {
    if (world === null || slabs.length === 0) return;
    const anchor = anchorOf();
    const count = slabs.length;
    const wrappedNow = wrapped();
    const fence = dimFence();
    const lo = fence !== null ? fence.first : 0;
    const hi = fence !== null ? fence.last : count - 1;
    const edge = Math.min(anchor - lo, hi - anchor);
    const deep = wrappedNow || plainEnds ? 1 : clamp(edge / Math.max(1, visibleCount * SPAN_REACH_SONGS), 0, 1);
    const tiltBlend = SPAN_CURVE_FLOOR + (1 - SPAN_CURVE_FLOOR) * deep;
    const effCurve = curve * tiltBlend;
    let effFade = fadeRange;
    if (!wrapped() && !plainEnds && slabs.length > visibleCount) {
      const shortSide = Math.min(anchor - lo, hi - anchor);
      effFade = clamp(shortSide * slotH * 0.92, slotH * 1.25, fadeRange);
    }
    const remap = fadeRange / effFade;
    const ySquash = effFade / fadeRange;
    for (const slab of slabs) {
      let dist = slab.index - anchor;
      if (wrappedNow) dist = wrapDist(dist, count);
      const side = Math.sign(dist) || 1;
      const dAbs = Math.abs(dist) * remap;
      const yAbs = depthAt(depthTable, dAbs) + (depthAt(depthTableFlat, dAbs) - depthAt(depthTable, dAbs)) * (1 - deep);
      slab.pureY = centerY + side * yAbs * ySquash;
      if (grab !== null && slab.index === grab.index) grab.ownCenter = slab.pureY;
    }
    let eased = 1;
    let settling = false;
    let holdTo = 0;
    if (grab !== null && grab.mode === 'settle') {
      settling = true;
      eased = 1 - Math.pow(1 - clamp((performance.now() - grab.settleStart) / SETTLE_MS, 0, 1), 4);
      holdTo = slabs.find((s) => s.index === grab?.target)?.pureY ?? grab.pointerY;
    }
    const nowMs = performance.now();
    const ldt = lastLayoutAt === 0 ? 0 : Math.min(DT_MAX, nowMs - lastLayoutAt);
    lastLayoutAt = nowMs;
    const approach = 1 - Math.exp(-(ldt / 1000) * SHIFT_RATE);
    const g = grab;
    const hole = g !== null && !wrappedNow ? (g.gap > g.index ? g.gap - 1 : g.gap) : -1;
    const smallRing = wrappedNow && count < visibleCount && count > 1;
    const seamCut = count / 2;
    const seamWindow = Math.min(0.45, count * 0.15);
    shiftsAlive = false;
    ghostAlive = false;
    const depthAtY = (y: number): { scale: number; tilt: number; op: number } => {
      const first = slabs[0];
      const last = slabs[slabs.length - 1];
      const second = slabs[1];
      const prev = slabs[slabs.length - 2];
      if (first === undefined || last === undefined || second === undefined || prev === undefined) {
        return { scale: 1, tilt: 0, op: 1 };
      }
      let pIdx = first.index;
      if (y <= first.pureY) {
        pIdx = first.index - (first.pureY - y) / Math.max(1, second.pureY - first.pureY);
      } else if (y >= last.pureY) {
        pIdx = last.index + (y - last.pureY) / Math.max(1, last.pureY - prev.pureY);
      } else {
        for (let i = 0; i < slabs.length - 1; i++) {
          const a = slabs[i];
          const b = slabs[i + 1];
          if (a === undefined || b === undefined) break;
          if (y >= a.pureY && y <= b.pureY) {
            pIdx = a.index + (y - a.pureY) / Math.max(1, b.pureY - a.pureY);
            break;
          }
        }
      }
      const dist = pIdx - anchor;
      const side = Math.sign(dist) || 1;
      const dAbs = Math.abs(dist) * remap;
      const yAbs = depthAt(depthTable, dAbs) + (depthAt(depthTableFlat, dAbs) - depthAt(depthTable, dAbs)) * (1 - deep);
      const n = Math.min(1, yAbs / fadeRange);
      return {
        scale: (1 - effCurve * n * n) * (1 + lensAmt * Math.exp(-dist * dist * lensQ)),
        tilt: -side * tiltMax * Math.pow(n, 1.5) * tiltBlend,
        op: n <= fadeHold ? 1 : Math.max(0, 1 - Math.pow((n - fadeHold) / (1 - fadeHold), 2)),
      };
    };
    for (const slab of slabs) {
      let dist = slab.index - anchor;
      if (wrappedNow) dist = wrapDist(dist, count);
      let target = 0;
      if (g !== null && slab.index !== g.index) {
        if (wrappedNow) {
          const relC = (((g.gap - g.index) % count) + count) % count;
          const rel = (((slab.index - g.index) % count) + count) % count;
          if (relC !== 0) {
            if (g.dir > 0) target = rel >= 1 && rel < relC ? -1 : 0;
            else target = rel >= relC ? 1 : 0;
          }
        } else if (slab.index > g.index) {
          target = slab.index <= hole ? -1 : 0;
        } else {
          target = slab.index >= hole ? 1 : 0;
        }
      }
      if (Math.abs(target - slab.shift) > 0.001 || Math.abs(slab.shift) > 0.001) shiftsAlive = true;
      slab.shift += (target - slab.shift) * approach;
      const ghostTarget = slab.ghost ? 1 : 0;
      if (Math.abs(ghostTarget - slab.ghostMix) > 0.001) ghostAlive = true;
      slab.ghostMix += (ghostTarget - slab.ghostMix) * approach;
      dist = wrappedNow ? wrapDist(dist + slab.shift, count) : dist + slab.shift;
      const side = Math.sign(dist) || 1;
      const dAbs = Math.abs(dist) * remap;
      const yAbs = depthAt(depthTable, dAbs) + (depthAt(depthTableFlat, dAbs) - depthAt(depthTable, dAbs)) * (1 - deep);
      const yOff = yAbs * ySquash;
      const n = Math.min(1, yAbs / fadeRange);
      let scale = (1 - effCurve * n * n) * (1 + lensAmt * Math.exp(-dist * dist * lensQ));
      let tilt = -side * tiltMax * Math.pow(n, 1.5) * tiltBlend;
      let opacity = (n <= fadeHold ? 1 : Math.max(0, 1 - Math.pow((n - fadeHold) / (1 - fadeHold), 2))) * (1 - 0.82 * slab.ghostMix) * (dimSpan !== null && (slab.index < dimSpan.first || slab.index > dimSpan.last) ? 0.13 : 1);
      if (smallRing) {
        const t = clamp((Math.abs(dist) - (seamCut - seamWindow)) / seamWindow, 0, 1);
        opacity *= 1 - t * t * (3 - 2 * t);
      }
      let y = Math.round((centerY + side * yOff) / pxStep) * pxStep;
      let zIdx = Math.round((1 - n) * 60);
      if (grab !== null && slab.index === grab.index) {
        const holdY = settling ? grab.pointerY + (holdTo - grab.pointerY) * eased : grab.pointerY;
        const d = depthAtY(holdY);
        const lift = settling ? 1 + 0.04 * (1 - eased) : 1.04;
        y = Math.round(holdY / pxStep) * pxStep;
        scale = d.scale * lift;
        tilt = d.tilt;
        opacity = settling ? 1 - (1 - d.op) * eased : 1;
        zIdx = 90;
      }
      const vis = n >= 1 || slab.hidden ? 'hidden' : 'visible';
      if (vis !== slab.lastVis) {
        slab.lastVis = vis;
        slab.el.style.visibility = vis;
        slab.lastY = Number.NaN;
        slab.lastOpacity = Number.NaN;
        slab.lastZ = Number.NaN;
      }
      if (vis === 'hidden') continue;
      if (y !== slab.lastY || scale !== slab.lastScale || tilt !== slab.lastTilt) {
        slab.lastY = y;
        slab.lastScale = scale;
        slab.lastTilt = tilt;
        slab.el.style.transform = `translate3d(0, ${y.toFixed(3)}px, 0) rotateX(${tilt.toFixed(3)}deg) scale(${scale.toFixed(4)})`;
      }
      if (opacity !== slab.lastOpacity) {
        slab.lastOpacity = opacity;
        slab.el.style.opacity = opacity.toFixed(4);
      }
      if (zIdx !== slab.lastZ) {
        slab.lastZ = zIdx;
        slab.el.style.zIndex = String(zIdx);
      }
    }
  };

  const updateGrab = (): void => {
    if (grab === null || grab.mode !== 'drag') return;
    const g = grab;
    let count = 0;
    for (const slab of slabs) {
      if (slab.index === g.index) continue;
      if (slab.pureY <= g.pointerY) count++;
    }
    const below = g.pointerY > g.ownCenter;
    g.dir = below ? 1 : -1;
    if (wrapped()) {
      const n = slabs.length;
      const anchorSlot = ((Math.round(position) % n) + n) % n;
      const firstIdx = (anchorSlot + Math.ceil(n / 2)) % n;
      let circ = (firstIdx + count + (below ? 1 : 0)) % n;
      if (reorderSpan !== null) {
        const arcLen = reorderSpan.last + 1 - reorderSpan.first;
        const off = (((circ - reorderSpan.first) % n) + n) % n;
        if (off > arcLen) circ = g.dir > 0 ? ((reorderSpan.last + 1) % n) : reorderSpan.first;
      }
      g.gap = circ;
      return;
    }
    let gap = count + (below ? 1 : 0);
    const lo = reorderSpan !== null ? reorderSpan.first : 0;
    const hi = reorderSpan !== null ? reorderSpan.last + 1 : slabs.length;
    g.gap = clamp(gap, lo, hi);
  };

  const beginGlide = (index: number, durationMs = 0): void => {
    let target = index;
    const fence = dimFence();
    if (wrapped()) target = position + wrapDist(index - position, slabs.length);
    else if (fence !== null) target = clamp(index, fence.first, fence.last);
    else target = clamp(index, 0, maxIndex());
    const from = position;
    const delta = target - from;
    if (delta === 0) return;
    glideFrom = from;
    glideDelta = delta;
    glideStart = performance.now();
    glideDuration = durationMs > 0 ? durationMs : Math.max(700, Math.min(3000, Math.abs(delta) / 0.9));
    gliding = true;
    velocity = 0;
    wake();
  };

  const wake = (): void => {
    if (!shown || parked || raf !== 0) return;
    cancelWarm();
    settled = false;
    last = 0;
    root?.classList.add('moving');
    raf = window.requestAnimationFrame(step);
  };

  const step = (ts: number): void => {
    raf = 0;
    const dtMs = last === 0 ? 16 : Math.min(DT_MAX, ts - last);
    last = ts;
    const dt = dtMs / 1000;
    if (slabs.length > 0) {
      if (holdDir !== 0) {
        if (performance.now() - lastHoldAt > STEP_HOLD_WATCHDOG_MS) {
          holdDir = 0;
          beginGlide(Math.round(position), 300);
        } else {
          position += holdDir * STEP_HOLD_SPEED * dt;
        }
      } else if (gliding) {
        const t = Math.min(1, (ts - glideStart) / glideDuration);
        position = glideFrom + glideDelta * (1 - Math.pow(1 - t, 4));
        if (t >= 1) {
          gliding = false;
          velocity = 0;
          const arrived = glideArrivedCb;
          glideArrivedCb = null;
          arrived?.();
        }
      } else if (velocity !== 0) {
        velocity *= Math.exp(-DECAY * dt);
        if (Math.abs(velocity) < CRAWL) velocity = 0;
        position += (velocity * dt) / slotH;
      }
      if (!wrapped()) {
        const fence = dimFence();
        const lo = fence !== null ? fence.first : 0;
        const hi = fence !== null ? fence.last : maxIndex();
        const clamped = clamp(position, lo, hi);
        if (clamped !== position) {
          position = clamped;
          if ((position <= lo && velocity < 0) || (position >= hi && velocity > 0)) velocity = 0;
        }
      }
      if (grab !== null && grabAuto !== 0 && grab.mode === 'drag') position += grabAuto * AUTO_SCROLL_SPEED * dt;
      if (grab !== null && grab.mode === 'settle') {
        const g = grab;
        if (g.committed && performance.now() - g.settleStart > SETTLE_MS + 900) grab = null;
      }
      layout();
      if (grab !== null) updateGrab();
    }
    const moving = holdDir !== 0 || gliding || velocity !== 0 || grab !== null || shiftsAlive || ghostAlive;
    const calm = holdDir === 0 && !gliding && grab === null && Math.abs(velocity) <= SETTLE_VELOCITY && !shiftsAlive;
    if (moving) {
      if (calm && !settled) {
        settled = true;
        settleCb?.();
        scheduleWarm();
      }
      if (!calm) settled = false;
      raf = window.requestAnimationFrame(step);
    } else {
      if (!settled) {
        settled = true;
        settleCb?.();
        scheduleWarm();
      }
      root?.classList.remove('moving');
      last = 0;
    }
  };

  const derive = (): void => {
    if (root === null || world === null) return;
    curve = clamp(0.45 + 0.3 * depth, 0.2, 0.9);
    tiltMax = 30 + 22 * depth;
    fadeHold = clamp(0.35 + 0.25 * depth, 0, 0.85);
    lensAmt = (1 / SLOT_USE - 1) * LENS_STRENGTH;
    slotH = region.height / visibleCount;
    cardH = Math.max(MIN_CARD_H, Math.floor(slotH * SLOT_USE * dpr) / dpr);
    cardW = Math.min(Math.floor(region.width * CARD_WIDTH_SHARE), Math.floor(cardH * CARD_ASPECT));
    centerX = region.width / 2;
    centerY = region.height / 2;
    fadeRange = Math.max(slotH, region.height * 0.5);
    pxStep = 1 / Math.max(1, dpr);
    root.style.left = `${region.x}px`;
    root.style.top = `${region.y}px`;
    root.style.width = `${region.width}px`;
    root.style.height = `${region.height}px`;
    root.style.setProperty('--rv2-fade', `${Math.round(region.height * 0.16)}px`);
    world.style.perspective = `${Math.round(Math.max(MIN_PERSPECTIVE, region.height * (1.3 - 0.45 * depth)))}px`;
    const buildTable = (c: number): number[] => {
      const table: number[] = [0];
      let acc = 0;
      for (let x = TABLE_STEP; x <= tableSlots + 1e-9; x += TABLE_STEP) {
        const n = Math.min(1, acc / fadeRange);
        const s = 1 - c * n * n;
        const t = (tiltMax * Math.pow(n, 1.5) * Math.PI) / 180;
        acc += slotH * s * Math.cos(t) * TABLE_STEP;
        table.push(acc);
      }
      return table;
    };
    depthTable = buildTable(curve);
    depthTableFlat = buildTable(curve * SPAN_CURVE_FLOOR);
    for (const slab of slabs) {
      slab.el.style.width = `${cardW}px`;
      slab.el.style.height = `${cardH}px`;
      slab.el.style.left = `${centerX}px`;
      slab.el.style.marginLeft = `${-cardW / 2}px`;
      slab.el.style.marginTop = `${-cardH / 2}px`;
      slab.lastY = NaN;
      slab.lastScale = NaN;
      slab.lastTilt = NaN;
      slab.lastOpacity = NaN;
      slab.lastZ = -1;
    }
    layout();
  };

  const cancelWarm = (): void => {
    if (warmTimer !== 0) {
      window.clearTimeout(warmTimer);
      warmTimer = 0;
    }
    if (warmRaf !== 0) {
      window.cancelAnimationFrame(warmRaf);
      warmRaf = 0;
    }
    warmQueue = [];
  };

  const pumpWarm = (): void => {
    warmRaf = 0;
    for (;;) {
      const img = warmQueue.shift();
      if (img === undefined) return;
      if (!img.isConnected) continue;
      warmedImgs.add(img);
      const next = (): void => {
        if (warmQueue.length === 0 || !shown || parked) return;
        warmRaf = window.requestAnimationFrame(pumpWarm);
      };
      img.decode().then(next, next);
      return;
    }
  };

  const warmBand = (): void => {
    warmTimer = 0;
    if (!shown || parked || world === null || !warmEnabled) return;
    const lo = -WARM_BAND_PX - cardH / 2;
    const hi = region.height + WARM_BAND_PX + cardH / 2;
    warmQueue = [];
    for (const slab of slabs) {
      if (slab.hidden || slab.pureY < lo || slab.pureY > hi) continue;
      const img = slab.el.querySelector<HTMLImageElement>(':scope > .rv2-art img.rv2-art-full');
      if (img !== null && !warmedImgs.has(img)) warmQueue.push(img);
    }
    if (warmQueue.length > 0) pumpWarm();
  };

  const scheduleWarm = (): void => {
    if (!warmEnabled || !shown || parked) return;
    cancelWarm();
    warmTimer = window.setTimeout(warmBand, WARM_DELAY_MS);
  };

  const beginPan = (event: PointerEvent, el: HTMLDivElement, onTap: (() => void) | null): void => {
    if (!shown || event.button !== 0) return;
    settled = false;
    const startX = event.clientX;
    const startY = event.clientY;
    const startPos = wrapped() ? position : clamp(position, 0, maxIndex());
    let dragging = false;
    const samples: Array<{ t: number; y: number }> = [];
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    const onMove = (move: PointerEvent): void => {
      const dx = move.clientX - startX;
      const dy = move.clientY - startY;
      const now = performance.now();
      samples.push({ t: now, y: move.clientY });
      while (samples.length > 2 && now - (samples[0]?.t ?? 0) > 100) samples.shift();
      if (!dragging) {
        if (Math.abs(dx) < DRAG_DEAD && Math.abs(dy) < DRAG_DEAD) return;
        dragging = true;
        gliding = false;
        glideArrivedCb = null;
        velocity = 0;
        holdDir = 0;
      }
      position = (() => {
        const fence = dimFence();
        if (fence !== null) return clamp(startPos - dy / slotH, fence.first, fence.last);
        if (wrapped()) return startPos - dy / slotH;
        return clamp(startPos - dy / slotH, 0, maxIndex());
      })();
      layout();
    };
    const detach = (): void => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', cancel);
    };
    const finish = (): void => {
      detach();
      if (!dragging) {
        if (onTap !== null) onTap();
        return;
      }
      suppressDbl = performance.now();
      const first = samples[0];
      const lastSample = samples[samples.length - 1];
      if (first !== undefined && lastSample !== undefined && lastSample.t > first.t) {
        velocity = clamp(((first.y - lastSample.y) / (lastSample.t - first.t)) * 1000, -WHEEL_MAX, WHEEL_MAX);
      }
      wake();
    };
    const cancel = (): void => {
      detach();
      if (dragging) {
        suppressDbl = performance.now();
        velocity = 0;
        wake();
      }
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', cancel);
  };

  const beginCardDrag = (event: PointerEvent, el: HTMLDivElement, index: number, onTap: () => void): void => {
    if (!shown || event.button !== 0) return;
    settled = false;
    const startY = event.clientY;
    let active = false;
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    const detach = (): void => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', cancel);
    };
    const release = (): void => {
      detach();
      if (!active || grab === null) {
        const tap = !active;
        grab = null;
        grabAuto = 0;
        if (tap) onTap();
        layout();
        return;
      }
      const g = grab;
      const n = slabs.length;
      const rel = wrapped() ? ((((g.gap - g.index) % n) + n) % n) : -1;
      const moved = rel >= 0 ? rel !== 0 && rel !== 1 : g.gap !== g.index && g.gap !== g.index + 1;
      if (!moved) {
        grab = null;
        grabAuto = 0;
        layout();
        return;
      }
      if (rel >= 0 && g.gap === 0 && g.dir > 0) g.gap = n;
      g.mode = 'settle';
      g.target = g.gap > g.index ? g.gap - 1 : g.gap;
      g.settleStart = performance.now();
      g.committed = true;
      reorderCb?.(g.index, g.gap);
      g.index = g.target;
      g.gap = g.index;
      wake();
    };
    const onMove = (move: PointerEvent): void => {
      const dy = move.clientY - startY;
      if (!active) {
        if (Math.abs(dy) < DRAG_DEAD) return;
        if (reorderSpan !== null && (index < reorderSpan.first || index > reorderSpan.last)) return;
        active = true;
        gliding = false;
        glideArrivedCb = null;
        velocity = 0;
        holdDir = 0;
        grab = { index, pointerY: move.clientY - region.y, ownCenter: 0, gap: index, dir: 1, mode: 'drag', target: index, settleStart: 0, committed: false };
      }
      if (grab === null) return;
      grab.pointerY = move.clientY - region.y;
      grabAuto = move.clientY < region.y + EDGE_SCROLL_PX ? -1 : move.clientY > region.y + region.height - EDGE_SCROLL_PX ? 1 : 0;
      wake();
      layout();
      updateGrab();
    };
    const finish = (): void => {
      release();
    };
    const cancel = (): void => {
      if (active) {
        grab = null;
        grabAuto = 0;
      }
      detach();
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', cancel);
  };

  const buildArtBlock = (el: HTMLDivElement, entry: RiverV2Entry, before?: Element | null): void => {
    if (entry.art === null) return;
    const art = document.createElement('div');
    art.className = 'rv2-art';
    const artUrl = entry.art;
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    if (entry.artThumb !== undefined && entry.artThumb !== null) {
      img.src = entry.artThumb;
      const full = document.createElement('img');
      full.className = 'rv2-art-full';
      full.alt = '';
      full.decoding = 'async';
      full.loading = 'lazy';
      full.onload = (): void => {
        full.classList.add('on');
      };
      full.src = artUrl;
      art.append(img, full);
    } else {
      img.src = artUrl;
      art.append(img);
    }
    const veil = document.createElement('div');
    veil.className = 'rv2-veil';
    if (before !== undefined && before !== null) {
      el.insertBefore(art, before);
      el.insertBefore(veil, before);
    } else {
      el.append(art, veil);
    }
  };

  const buildSlab = (entry: RiverV2Entry, index: number, host: HTMLDivElement): Slab => {
    const el = document.createElement('div');
    el.className = entry.art === null ? 'rv2-card rv2-card-plain' : 'rv2-card';
    if (entry.ghost === true) {
      el.classList.add('rv2-ghost');
      el.classList.remove('rv2-card-plain');
      el.animate([{ opacity: '0' }, { opacity: '0.18' }], { duration: ARRIVE_MS, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' });
    }
    el.dataset.index = String(index);
    el.dataset.id = entry.id;
    el.style.setProperty('--slab-index', String(index));
    if (entry.id === committedId) el.classList.add('committed');
    if (entry.tone !== undefined && entry.tone !== null) el.style.setProperty('--rv2-tone', entry.tone);
    buildArtBlock(el, entry);
    const text = document.createElement('div');
    text.className = 'rv2-text';
    const title = document.createElement('span');
    title.className = 'rv2-title';
    title.textContent = entry.title;
    text.append(title);
    if (entry.meta.length > 0) {
      const meta = document.createElement('span');
      meta.className = 'rv2-meta';
      meta.textContent = entry.meta.join(' · ');
      text.append(meta);
    }
    el.append(text);
    host.append(el);
    el.addEventListener('pointerdown', (event) => {
      const live = Number(el.dataset.index);
      if (reorder) beginCardDrag(event, el, live, () => {
        if (entryCb !== null) entryCb(entry.id);
      });
      else beginPan(event, el, () => {
        if (entryCb !== null) entryCb(entry.id);
      });
    });
    el.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      if (!shown) return;
      if (el.getBoundingClientRect().height < cardH * CONTEXT_MIN_RATIO) return;
      if (contextCb !== null) contextCb(entry.id, el);
    });
    return {
      el,
      id: entry.id,
      sig: sigOf(entry),
      index,
      ghost: entry.ghost === true,
      ghostMix: entry.ghost === true ? 1 : 0,
      hidden: false,
      pureY: 0,
      shift: 0,
      lastY: NaN,
      lastScale: NaN,
      lastTilt: NaN,
      lastOpacity: NaN,
      lastZ: -1,
      lastVis: '',
    };
  };

  const bindInput = (): void => {
    if (root === null || voidEl === null) return;
      root.addEventListener(
      'wheel',
      (event) => {
        if (!shown || grab !== null) return;
        event.preventDefault();
        gliding = false;
        glideArrivedCb = null;
        holdDir = 0;
        settled = false;
        velocity = clamp(velocity - event.deltaY * WHEEL_GAIN, -WHEEL_MAX, WHEEL_MAX);
        wake();
      },
      { passive: false },
    );

    voidEl.addEventListener('pointerdown', (event) => {
      beginPan(event, voidEl as HTMLDivElement, null);
    });

    voidEl.addEventListener('dblclick', (event) => {
      if (!shown) return;
      if (performance.now() - suppressDbl < 400) return;
      event.preventDefault();
      if (homeCb !== null) homeCb();
    });
  };

  const departSlab = (slab: Slab): void => {
    const el = slab.el;
    el.classList.add('rv2-departing');
    window.setTimeout(() => el.remove(), DEPART_MS + 40);
  };

  const applyGhostState = (slab: Slab, entry: RiverV2Entry): void => {
    const ghost = entry.ghost === true;
    slab.ghost = ghost;
    slab.sig = sigOf(entry);
    slab.el.classList.toggle('rv2-ghost', ghost);
    slab.el.classList.toggle('rv2-card-plain', entry.art === null && !ghost);
  };

  const paintSlab = (slab: Slab, entry: RiverV2Entry): void => {
    const el = slab.el;
    applyGhostState(slab, entry);
    if (entry.tone !== undefined && entry.tone !== null) el.style.setProperty('--rv2-tone', entry.tone);
    else el.style.removeProperty('--rv2-tone');
    const artSig = `${entry.art ?? ''}\u0000${entry.artThumb ?? ''}`;
    if (el.dataset.artSig !== artSig) {
      el.dataset.artSig = artSig;
      el.querySelector(':scope > .rv2-art')?.remove();
      el.querySelector(':scope > .rv2-veil')?.remove();
      buildArtBlock(el, entry, el.querySelector(':scope > .rv2-text'));
    }
    const text = el.querySelector<HTMLElement>(':scope > .rv2-text');
    if (text === null) return;
    const title = text.querySelector<HTMLElement>(':scope > .rv2-title');
    let meta = text.querySelector<HTMLElement>(':scope > .rv2-meta');
    const nextMeta = entry.meta.join(' · ');
    const textChanged = (title?.textContent ?? '') !== entry.title || (meta?.textContent ?? '') !== nextMeta;
    if (title !== null && title.textContent !== entry.title) title.textContent = entry.title;
    if (entry.meta.length > 0) {
      if (meta === null) {
        meta = document.createElement('span');
        meta.className = 'rv2-meta';
        text.append(meta);
      }
      if (meta.textContent !== nextMeta) meta.textContent = nextMeta;
    } else {
      meta?.remove();
    }
    if (textChanged) {
      text.animate([{ opacity: '0.35' }, { opacity: '1' }], {
        duration: 700,
        easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
      });
    }
  };

  return {
    // probe surface: the live drag-grab geometry, for the tour's synthetic drag
    // and the drag probes (harmless when idle)
    __drag: (): { reorder: boolean; grab: boolean; index: number; gap: number; pointerY: number; ownCenter: number; regionY: number; pureYs: number[] } => ({
      reorder,
      grab: grab !== null,
      index: grab?.index ?? -1,
      gap: grab?.gap ?? -1,
      pointerY: Math.round(grab?.pointerY ?? -1),
      ownCenter: Math.round(grab?.ownCenter ?? -1),
      regionY: Math.round(region.y),
      pureYs: slabs.map((s) => Math.round(s.pureY)),
    }),
    mount(next: RiverV2Region, nextDpr: number, rootId = 'river-v2'): void {
      if (root === null || world === null || voidEl === null) {
        root = document.createElement('div');
        root.id = rootId;
        root.className = 'rv2-root';
        voidEl = document.createElement('div');
        voidEl.className = 'rv2-void';
        world = document.createElement('div');
        world.className = 'rv2-world';
        root.append(voidEl, world);
        document.body.append(root);
        bindInput();
      }
      dpr = nextDpr;
      region = next;
      derive();
    },
    setRegion(next: RiverV2Region, nextDpr?: number): void {
      if (root === null) return;
      region = next;
      if (typeof nextDpr === 'number') dpr = nextDpr;
      derive();
      scheduleWarm();
    },
    setEntries(entries: RiverV2Entry[], anchor?: number): void {
      if (world === null) return;
      dimSpan = null;
      let commitMoved = false;
      if (slabs.length > 0 && !wrapped()) {
        const newPos = typeof anchor === 'number' ? clamp(anchor, 0, Math.max(0, entries.length - 1)) : position;
        const fresh = new Map<string, number>();
        entries.forEach((entry, i) => fresh.set(entry.id, i));
        const grabbing = grab !== null && grab.mode === 'settle';
        let grabbedId: string | null = null;
        if (grabbing && grab !== null) {
          const gSlab = slabs.find((s) => s.index === grab?.index);
          if (gSlab !== undefined) grabbedId = gSlab.id;
        }
        for (const slab of slabs) {
          const next = fresh.get(slab.id);
          if (next === undefined) continue;
          if (slab.id === grabbedId) {
            slab.shift = 0;
            continue;
          }
          const oldDist = slab.index - position + slab.shift;
          slab.shift = oldDist - (next - newPos);
          if (Math.abs(slab.shift) > 0.001) commitMoved = true;
        }
        if (typeof anchor === 'number') position = newPos;
      }
      if (!(grab !== null && grab.mode === 'settle' && grab.committed)) {
        grab = null;
        grabAuto = 0;
      }
      if (slabs.length === 0 && entries.length > 0) position = 0;
      const byId = new Map<string, Slab>();
      let diffable = entries.length === slabs.length;
      if (diffable) {
        for (const slab of slabs) byId.set(slab.id, slab);
        for (const entry of entries) {
          const slab = byId.get(entry.id);
          if (slab === undefined || slab.sig !== sigOf(entry)) {
            diffable = false;
            break;
          }
        }
      }
      if (diffable) {
        entries.forEach((entry, index) => {
          const slab = byId.get(entry.id);
          if (slab === undefined) return;
          slab.index = index;
          if (wrapped()) slab.shift = 0;
          slab.el.dataset.index = String(index);
          slab.el.style.setProperty('--slab-index', String(index));
        });
        slabs.sort((a, b) => a.index - b.index);
      } else {
        const alive = new Map<string, Slab>();
        for (const slab of slabs) alive.set(slab.id, slab);
        const plan: Array<{ slab: Slab | null; entry: RiverV2Entry }> = [];
        for (const entry of entries) {
          const slab = alive.get(entry.id);
          if (slab !== undefined) {
            alive.delete(entry.id);
            plan.push({ slab, entry });
          } else {
            plan.push({ slab: null, entry });
          }
        }
        for (const slab of alive.values()) departSlab(slab);
        const host = world;
        slabs = plan.map(({ slab, entry }) => {
          const s = slab ?? buildSlab(entry, 0, host);
          if (s.sig !== sigOf(entry)) paintSlab(s, entry);
          return s;
        });
        entries.forEach((entry, index) => {
          const slab = slabs[index];
          if (slab === undefined) return;
          slab.index = index;
          if (wrapped()) slab.shift = 0;
          slab.el.dataset.index = String(index);
          slab.el.style.setProperty('--slab-index', String(index));
        });
      }
      position = wrapped() ? (((position % slabs.length) + slabs.length) % slabs.length) : clamp(position, 0, maxIndex());
      derive();
      if (commitMoved) wake();
      scheduleWarm();
    },
    scrollTo(index: number): void {
      gliding = false;
      glideArrivedCb = null;
      velocity = 0;
      holdDir = 0;
      position = wrapped() ? (((index % slabs.length) + slabs.length) % slabs.length) : clamp(index, 0, maxIndex());
      layout();
    },
    glideTo(index: number, durationMs = 0, onArrived?: () => void): void {
      glideArrivedCb = onArrived ?? null;
      beginGlide(index, durationMs);
    },
    scrollPosition(): number {
      return position;
    },
    setLayout(partial: Partial<RiverV2Layout>): void {
      if (typeof partial.visibleCount === 'number') visibleCount = clamp(Math.round(partial.visibleCount), 1, 12);
      if (typeof partial.depth === 'number') depth = clamp(partial.depth, 0, 2);
      if (typeof partial.ring === 'boolean') ring = partial.ring;
      if (typeof partial.smallSetPin === 'boolean') smallSetPin = partial.smallSetPin;
      if (typeof partial.reorder === 'boolean') reorder = partial.reorder;
      if (partial.reorderSpan !== undefined) reorderSpan = partial.reorderSpan;
      if (typeof partial.plainEnds === 'boolean') plainEnds = partial.plainEnds;
      if (typeof partial.tableSlots === 'number') tableSlots = clamp(Math.round(partial.tableSlots), TABLE_MAX, 512);
      if (typeof partial.warmBand === 'boolean') warmEnabled = partial.warmBand;
      derive();
    },
    layoutOptions(): { ring: boolean; smallSetPin: boolean; plainEnds: boolean } {
      return { ring, smallSetPin, plainEnds };
    },
    park(): void {
      parked = true;
      cancelWarm();
      if (raf !== 0) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
      root?.classList.add('parked');
      const lo = -WARM_BAND_PX - cardH / 2;
      const hi = region.height + WARM_BAND_PX + cardH / 2;
      culled = [];
      for (const slab of slabs) {
        if (slab.pureY >= lo && slab.pureY <= hi) continue;
        slab.el.style.display = 'none';
        culled.push(slab);
      }
    },
    unpark(): void {
      parked = false;
      root?.classList.remove('parked');
      for (const slab of culled) slab.el.style.display = '';
      culled = [];
      wake();
      scheduleWarm();
    },
    setVisible(next: boolean): void {
      shown = next;
      root?.classList.toggle('on', next);
      if (!next) root?.classList.remove('moving');
      if (!next) {
        cancelWarm();
        window.cancelAnimationFrame(raf);
        raf = 0;
        velocity = 0;
        gliding = false;
        glideArrivedCb = null;
        grab = null;
        grabAuto = 0;
        last = 0;
      } else {
        scheduleWarm();
      }
    },
    onHome(cb: () => void): void {
      homeCb = cb;
    },
    onEntryActivated(cb: (id: string) => void): void {
      entryCb = cb;
    },
    onEntryContext(cb: (id: string, card: HTMLDivElement) => void): void {
      contextCb = cb;
    },
    onEntryReordered(cb: (from: number, gap: number) => void): void {
      reorderCb = cb;
    },
    onSettle(cb: () => void): void {
      settleCb = cb;
    },
    setCommitted(id: string | null): void {
      committedId = id;
      for (const slab of slabs) slab.el.classList.toggle('committed', slab.id === committedId);
    },
    setDimSpan(first: number, last: number | null, bounds = true): void {
      dimSpan = last === null || last < first ? null : { first, last, bounds };
      const fence = dimFence();
      position = fence !== null ? clamp(position, fence.first, fence.last) : clamp(position, 0, maxIndex());
      derive();
    },
    step(dir: 1 | -1, repeat = false): void {
      const destination = gliding ? glideFrom + glideDelta : this.scrollPosition();
      const target = (repeat ? Math.round(this.scrollPosition()) : Math.round(destination)) + dir;
      this.glideTo(target, repeat ? STEP_CHAIN_MS : gliding ? STEP_CHAIN_MS : STEP_TAP_MS);
    },
    stepHold(dir: 1 | -1): void {
      if (!shown || slabs.length === 0) return;
      holdDir = dir;
      lastHoldAt = performance.now();
      gliding = false;
      glideArrivedCb = null;
      velocity = 0;
      wake();
    },
    stepRelease(): void {
      if (holdDir === 0) return;
      holdDir = 0;
      beginGlide(Math.round(clampPos(position)), 300);
    },
    centerId(): string | null {
      if (slabs.length === 0) return null;
      const anchor = anchorOf();
      const slab = slabs.find((s) => s.index === Math.round(anchor));
      return slab?.id ?? null;
    },
    entryRect(id: string): DOMRect | null {
      const slab = slabs.find((s) => s.id === id);
      return slab !== undefined ? slab.el.getBoundingClientRect() : null;
    },
    hideEntry(id: string): void {
      const slab = slabs.find((s) => s.id === id);
      if (slab === undefined) return;
      slab.hidden = true;
      layout();
    },
    destroy(): void {
      cancelWarm();
      culled = [];
      window.cancelAnimationFrame(raf);
      root?.remove();
      root = null;
      world = null;
      voidEl = null;
      slabs = [];
    },
  };
}
