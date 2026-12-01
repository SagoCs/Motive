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
  edgeScrub?: boolean;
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
    onDragEnd(cb: (index: number) => void): void;
    onSettle(cb: () => void): void;
  setCommitted(id: string | null): void;
  setDragProxyClosing(closing: boolean): void;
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
const WHEEL_NOTCH = 100;
const WHEEL_GAIN = 2.8;
// A/B switch for the owner's hand (2026-12-01): false = the wheel as it was
// before 2026-11-30, a fixed push for every wheel step; true = one notch is
// exactly one card. One word plus a build flips it; it leaves when ruled.
const SIZED_FLING = false;
const WHEEL_MAX = 13000;
const DECAY = 3.1;
const CRAWL = 5;
const SETTLE_VELOCITY = 260;
const DT_MAX = 50;
const DRAG_DEAD = 8;
const WHEEL_QUIET = 140;
const SETTLE_TIME = Math.round(4000 / DECAY);
const DRAG_DEAD_ZONE = 0.1;
const AUTO_SCROLL_SPEED = 3.5;
const EDGE_SCROLL_PX = 64;
const EDGE_SCRUB_MAX_SPEED = 16;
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
  let glideEnd = 0;
  let glideM = 0;
  let lastFlingAt = 0;
  let wheelAcc = 0;
  let fadePx = 110;
  let yToDist: ((y: number) => number) | null = null;
  let raf = 0;
  let stepping = false;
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
  let edgeScrub = false;
  let reorderCb: ((from: number, gap: number) => void) | null = null;
  let dragEndCb: ((index: number) => void) | null = null;
  let settleCb: (() => void) | null = null;
  let settled = true;
  let grab: {
    id: string;
    index: number;
    pointerY: number;
    ownCenter: number;
    gap: number;
    slot: number;
    dir: 1 | -1;
    mode: 'drag' | 'settle';
    target: number;
    settleStart: number;
    committed: boolean;
    anchorTo: number | null;
    wide: boolean;
  } | null = null;
  let grabAuto = 0;
  let dragLayer: HTMLDivElement | null = null;
  let dragWorld: HTMLDivElement | null = null;
  let dragProxy: HTMLDivElement | null = null;
  let dragSource: HTMLDivElement | null = null;
  let dragProxyClosing = false;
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

  const clearDragProxy = (): void => {
    dragSource?.classList.remove('rv2-drag-source');
    dragLayer?.remove();
    dragLayer = null;
    dragWorld = null;
    dragProxy = null;
    dragSource = null;
  };

  const syncDragProxy = (): void => {
    if (!edgeScrub || grab === null || !shown || parked || world === null) {
      clearDragProxy();
      return;
    }
    const source = slabs.find((slab) => slab.id === grab?.id)?.el;
    if (source === undefined) {
      clearDragProxy();
      return;
    }
    if (dragSource !== source || dragLayer === null || dragWorld === null || dragProxy === null) {
      clearDragProxy();
      dragLayer = document.createElement('div');
      dragLayer.className = dragProxyClosing ? 'rv2-drag-layer rv2-drag-layer-closing' : 'rv2-drag-layer';
      dragWorld = document.createElement('div');
      dragWorld.className = 'rv2-world';
      dragProxy = source.cloneNode(true) as HTMLDivElement;
      dragProxy.className = source.className.replace(/\srv2-drag-source\b/g, '') + ' rv2-queue-drag-card';
      dragProxy.setAttribute('aria-hidden', 'true');
      dragProxy.style.pointerEvents = 'none';
      dragWorld.append(dragProxy);
      dragLayer.append(dragWorld);
      document.body.append(dragLayer);
      source.classList.add('rv2-drag-source');
      dragSource = source;
    }
    if (dragLayer === null || dragWorld === null || dragProxy === null) return;
    dragLayer.style.left = `${region.x}px`;
    dragLayer.style.top = `${region.y}px`;
    dragLayer.style.width = `${region.width}px`;
    dragLayer.style.height = `${region.height}px`;
    dragWorld.style.perspective = world.style.perspective;
    const className = source.className.replace(/\srv2-drag-source\b/g, '') + ' rv2-queue-drag-card';
    if (dragProxy.className !== className) dragProxy.className = className;
    const sourceFullArt = source.querySelector<HTMLImageElement>('.rv2-art-full');
    const proxyFullArt = dragProxy.querySelector<HTMLImageElement>('.rv2-art-full');
    if (sourceFullArt !== null && proxyFullArt !== null && proxyFullArt.className !== sourceFullArt.className) {
      proxyFullArt.className = sourceFullArt.className;
    }
    if (dragProxy.style.width !== source.style.width) dragProxy.style.width = source.style.width;
    if (dragProxy.style.height !== source.style.height) dragProxy.style.height = source.style.height;
    if (dragProxy.style.left !== source.style.left) dragProxy.style.left = source.style.left;
    if (dragProxy.style.marginLeft !== source.style.marginLeft) dragProxy.style.marginLeft = source.style.marginLeft;
    if (dragProxy.style.marginTop !== source.style.marginTop) dragProxy.style.marginTop = source.style.marginTop;
    if (dragProxy.style.transform !== source.style.transform) dragProxy.style.transform = source.style.transform;
    if (dragProxy.style.opacity !== source.style.opacity) dragProxy.style.opacity = source.style.opacity;
    if (dragProxy.style.zIndex !== source.style.zIndex) dragProxy.style.zIndex = source.style.zIndex;
    if (dragProxy.style.visibility !== source.style.visibility) dragProxy.style.visibility = source.style.visibility;
  };

  const edgeScrubSpeed = (localY: number): number => {
    const band = Math.min(180, Math.max(EDGE_SCROLL_PX, region.height * 0.22));
    if (localY < band) {
      const depth = clamp((band - localY) / band, 0, 1);
      return -1.5 - (EDGE_SCRUB_MAX_SPEED - 1.5) * depth * depth;
    }
    if (localY > region.height - band) {
      const depth = clamp((localY - (region.height - band)) / band, 0, 1);
      return 1.5 + (EDGE_SCRUB_MAX_SPEED - 1.5) * depth * depth;
    }
    return 0;
  };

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
    const yAbsAt = (dAbs: number): number =>
      depthAt(depthTable, dAbs) + (depthAt(depthTableFlat, dAbs) - depthAt(depthTable, dAbs)) * (1 - deep);
    // how many cards from the anchor a spot on screen lies: the depth table
    // read backwards (the drop target is read through it, so it outlives layout)
    const distAtY = (y: number): number => {
      const side = Math.sign(y - centerY) || 1;
      const want = Math.abs(y - centerY) / ySquash;
      let lo = 0;
      let hi = (depthTable.length - 1) * TABLE_STEP;
      for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (yAbsAt(mid) < want) lo = mid;
        else hi = mid;
      }
      return (side * (lo + hi)) / 2 / remap;
    };
    yToDist = distAtY;
    // the held card wears the look of the spot it is over, read straight from
    // its distance to the center line — never from slab order: a ring's first
    // slab is not its top card, and order-reading collapsed the card to nothing
    const depthAtY = (y: number): { scale: number; tilt: number; op: number } => {
      if (slabs.length < 2) return { scale: 1, tilt: 0, op: 1 };
      const side = Math.sign(y - centerY) || 1;
      const want = Math.abs(y - centerY) / ySquash;
      const n = Math.min(1, want / fadeRange);
      const dist = distAtY(y);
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
          const relC = g.wide && g.dir > 0 ? count : (((g.gap - g.index) % count) + count) % count;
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
        opacity = settling ? (1 - (1 - d.op) * eased) * (slab.ghost ? 1 - 0.82 * slab.ghostMix : 1) : 1;
        zIdx = 90;
      }
      // the card in the hand is never hidden, however far its own seat has
      // drifted while the list scrolled under the hand
      const vis = (n >= 1 && !(grab !== null && slab.index === grab.index)) || slab.hidden ? 'hidden' : 'visible';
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
    syncDragProxy();
  };

  const updateGrab = (): void => {
    if (grab === null || grab.mode !== 'drag') return;
    const g = grab;
    const n = slabs.length;
    // the hole is the slot nearest the pointer, so the held card always sits
    // inside the hole it will drop into. Slots are read from the cards' own
    // rest positions, never from a guess about which card is on top: that
    // guess was wrong by one whenever the list rested a hair off a card.
    const base = anchorOf();
    let place = base + (yToDist !== null ? yToDist(g.pointerY) : g.slot - base);
    if (wrapped()) {
      // a ring's two edges are one seam: the hole stays on the edge the pointer
      // is on and never leaps to the card shown at the opposite edge
      let lo = Infinity;
      let hi = -Infinity;
      for (const slab of slabs) {
        const d = wrapDist(slab.index - base, n);
        if (d < lo) lo = d;
        if (d > hi) hi = d;
      }
      place = clamp(place, base + lo, base + hi);
    }
    let slot = Math.round(place);
    if (slot === g.slot + 1 && place < g.slot + 0.5 + DRAG_DEAD_ZONE) slot = g.slot;
    else if (slot === g.slot - 1 && place > g.slot - 0.5 - DRAG_DEAD_ZONE) slot = g.slot;
    // the card travels the way the hole last moved: the one rule that still
    // holds while the list scrolls under the hand and the card's own seat goes
    // round the ring and reappears at the other edge of the screen
    const stepBy = ((slot - g.slot) % n + n) % n;
    if (stepBy !== 0) g.dir = stepBy * 2 <= n ? 1 : -1;
    if (g.wide) slot = g.slot;
    const here = ((slot % n) + n) % n;
    const beside = g.dir > 0 ? (g.index - 1 + n) % n : (g.index + 1) % n;
    if (!g.wide && wrapped() && n > 2 && stepBy !== 0 && here === beside) g.wide = true;
    g.slot = slot;
    if (wrapped()) {
      let circ = g.dir > 0 ? (here + 1) % n : here;
      if (reorderSpan !== null) {
        const arcLen = reorderSpan.last + 1 - reorderSpan.first;
        const off = (((circ - reorderSpan.first) % n) + n) % n;
        if (off > arcLen) circ = g.dir > 0 ? ((reorderSpan.last + 1) % n) : reorderSpan.first;
      }
      g.gap = circ;
      return;
    }
    const target = clamp(slot, 0, maxIndex());
    const lo = reorderSpan !== null ? reorderSpan.first : 0;
    const hi = reorderSpan !== null ? reorderSpan.last + 1 : slabs.length;
    g.gap = clamp(target > g.index ? target + 1 : target, lo, hi);
  };

  // the glide itself: toward one spot, counted from where the list stands now
  const startGlide = (target: number, durationMs: number, startSpeed: number): void => {
    const from = position;
    const delta = target - from;
    if (delta === 0) return;
    glideFrom = from;
    glideDelta = delta;
    glideEnd = target;
    glideStart = performance.now();
    glideDuration = durationMs > 0 ? durationMs : Math.max(700, Math.min(3000, Math.abs(delta) / 0.9));
    // how fast the list already is when the glide takes over, in run-lengths:
    // 0 is a start from a standstill, 3 is a stop under one constant brake
    glideM = startSpeed * delta > 0 ? (startSpeed * glideDuration) / 1000 / delta : 0;
    gliding = true;
    velocity = 0;
    wake();
  };

  // a glide asked for by card: on a ring it takes the short way round, which
  // is right for a card that was chosen
  const beginGlide = (index: number, durationMs = 0, startSpeed = 0): void => {
    let target = index;
    const fence = dimFence();
    if (wrapped()) target = position + wrapDist(index - position, slabs.length);
    else if (fence !== null) target = clamp(index, fence.first, fence.last);
    else target = clamp(index, 0, maxIndex());
    startGlide(target, durationMs, startSpeed);
  };

  // the glide's path over its run (0 to 1). A standstill start keeps the house
  // drift; a moving start keeps the list's own speed, so it only ever slows.
  const glideCurve = (s: number): number => {
    const m = glideM;
    if (m <= 0) return 1 - Math.pow(1 - s, 4);
    if (m >= 3) return 1 - Math.pow(1 - s, m);
    return m * s + (3 - 2 * m) * s * s + (m - 2) * s * s * s;
  };
  const glideSlope = (s: number): number => {
    const m = glideM;
    if (m <= 0) return 4 * Math.pow(1 - s, 3);
    if (m >= 3) return m * Math.pow(1 - s, m - 1);
    return m + 2 * (3 - 2 * m) * s + 3 * (m - 2) * s * s;
  };
  // the list's speed right now, in pixels per second, while a glide carries it
  const glideVelocity = (): number =>
    gliding ? (glideDelta * glideSlope(clamp((performance.now() - glideStart) / glideDuration, 0, 1)) * 1000 * slotH) / glideDuration : 0;

  // nothing rests between cards: wherever a fling or a drop leaves the list,
  // it eases onto the nearest card
  const restOnCard = (): void => {
    if (gliding || velocity !== 0 || holdDir !== 0) return;
    if (grab !== null && grab.committed && grab.anchorTo !== null) return;
    let target = clampPos(Math.round(position));
    const g = grab;
    if (wrapped() && g !== null && g.mode === 'settle') {
      // a dropped card rests on the edge it was dropped on: where the two edges
      // of a ring meet, the nearer card can be the one at the opposite edge
      const n = slabs.length;
      const side = Math.sign(wrapDist(g.target - position, n));
      if (side !== 0 && Math.sign(wrapDist(g.target - target, n)) !== side) {
        target = Math.floor(position) + Math.ceil(position) - target;
      }
    }
    const travel = Math.abs(target - position);
    if (travel < 1e-6) {
      position = target;
      return;
    }
    beginGlide(target, clamp(travel * 900, 260, SETTLE_TIME));
  };

  // a fling never dies between cards and never turns back: where it would have
  // stopped picks the card, and a card the list has already passed is no candidate
  const settleFling = (frameMs: number): void => {
    const heading = Math.abs(velocity) < CRAWL ? 0 : Math.sign(velocity);
    let target = Math.round(position + velocity / (DECAY * slotH));
    if (heading > 0 && target < position) target = Math.floor(position) + 1;
    else if (heading < 0 && target > position) target = Math.ceil(position) - 1;
    const rest = clampPos(target);
    const travel = Math.abs(rest - position);
    const speed = velocity / slotH;
    // the glide begins at the speed the list has, so the hand-over is one
    // motion: its length is the time that speed needs to stop over the travel
    // under one even brake (twice the travel over the speed)
    const duration = heading === 0 ? clamp(travel * 900, 260, SETTLE_TIME) : clamp((2 * travel) / Math.abs(speed) * 1000, 120, SETTLE_TIME);
    velocity = 0;
    // the card is already counted the way the spin was going, so the glide
    // starts straight toward it: the short way round a ring is the way back
    // for a long spin on a short ring, and a spin never turns back
    startGlide(rest, duration, speed);
    if (!gliding) return;
    // the frame that hands over still moves, and the glide's clock starts
    // where that frame did: the hand-over costs no frame
    glideStart = performance.now() - frameMs;
    position = glideFrom + glideDelta * glideCurve(clamp(frameMs / glideDuration, 0, 1));
    if (Math.abs(glideEnd - position) * slotH * dpr < 0.5) {
      position = glideEnd;
      gliding = false;
    }
  };

  // a ring can be written starting anywhere: pick the start that leaves every
  // other card on the slot it already has, so a drop never turns the ring
  const anchorAfterMove = (from: number, to: number): number => {
    const n = slabs.length;
    const a = (((position % n) + n) % n);
    const movedTo = (index: number): number =>
      from < to ? (index > from && index <= to ? index - 1 : index) : from > to ? (index >= to && index < from ? index + 1 : index) : index;
    // judge each card by where the parting is taking it, not by how far its
    // slide has got: the drop lands the whole picture the hole promised
    const g = grab;
    const relC = g !== null && g.wide && g.dir > 0 ? n : g !== null ? (((g.gap - g.index) % n) + n) % n : 0;
    const dir = g !== null ? g.dir : 1;
    const aim = (index: number): number => {
      const rel = (((index - from) % n) + n) % n;
      if (relC === 0) return 0;
      return dir > 0 ? (rel >= 1 && rel < relC ? -1 : 0) : rel >= relC ? 1 : 0;
    };
    let best = a;
    let bestMiss = Infinity;
    for (const cand of [a, a - 1, a + 1]) {
      let miss = 0;
      for (const slab of slabs) {
        if (slab.index === from) continue;
        miss += Math.abs(wrapDist(movedTo(slab.index) - cand, n) - wrapDist(slab.index - a + aim(slab.index), n));
      }
      if (miss < bestMiss - 1e-6) {
        bestMiss = miss;
        best = cand;
      }
    }
    return position - a + best;
  };

  const slotOf = (index: number): number => {
    const base = anchorOf();
    return wrapped() ? base + wrapDist(index - base, slabs.length) : index;
  };

  // the last card to step aside: the one seated next to the held card's own
  // seat, on the far side of a full turn
  const besideCard = (): Slab | undefined => {
    const g = grab;
    if (g === null) return undefined;
    const n = slabs.length;
    return slabs.find((s) => s.index === (g.dir > 0 ? g.index - 1 + n : g.index + 1) % n);
  };

  // one turn is all a ring holds: once that last card has stepped aside, every
  // other card stands one slot off its seat, which is exactly the picture of
  // nobody stepping aside with the list one card on — so turn the list that one
  // card and let the hole be the held card's own seat again
  const foldRing = (): void => {
    const g = grab;
    if (g === null || !g.wide) return;
    g.wide = false;
    position += g.dir;
    for (const slab of slabs) slab.shift = 0;
    g.slot += g.dir;
  };

  const wake = (): void => {
    // a frame already running books the next one itself when there is motion
    if (!shown || parked || raf !== 0 || stepping) return;
    cancelWarm();
    settled = false;
    last = 0;
    root?.classList.add('moving');
    raf = window.requestAnimationFrame(step);
  };

  const step = (ts: number): void => {
    raf = 0;
    stepping = true;
    const fresh = last === 0;
    const dtMs = fresh ? 16 : Math.min(DT_MAX, ts - last);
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
        const t = clamp((ts - glideStart) / glideDuration, 0, 1);
        position = glideFrom + glideDelta * glideCurve(t);
        // a glide ends on the frame of its last visible step: once under half a
        // device pixel is left there is nothing more to draw, so it rests here
        // instead of creeping on whole pixels after it already looks still
        if (t >= 1 || Math.abs(glideEnd - position) * slotH * dpr < 0.5) {
          gliding = false;
          velocity = 0;
          position = glideEnd;
          const arrived = glideArrivedCb;
          glideArrivedCb = null;
          arrived?.();
        }
      } else if (velocity !== 0) {
        if (performance.now() - lastFlingAt > WHEEL_QUIET) settleFling(dtMs);
        else {
          // the first frame after an impulse covers the time that really passed
          // since it, whatever the screen's refresh
          const d = fresh ? clamp((performance.now() - lastFlingAt) / 1000, 0, DT_MAX / 1000) : dt;
          velocity *= Math.exp(-DECAY * d);
          position += (velocity * d) / slotH;
        }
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
      if (grab !== null && grabAuto !== 0 && grab.mode === 'drag') {
        const speed = edgeScrub ? grabAuto : grabAuto * AUTO_SCROLL_SPEED;
        position = clampPos(position + speed * dt);
      }
      const held = grab;
      if (held !== null && held.mode === 'drag' && held.wide) {
        const beside = besideCard();
        if (beside !== undefined && Math.abs(beside.shift + held.dir) < 0.02) foldRing();
      }
      if (grab === null || grab.mode === 'settle') restOnCard();
      if (grab !== null && grab.mode === 'settle') {
        const g = grab;
        if (performance.now() - g.settleStart > SETTLE_MS + (g.committed ? 900 : 120)) {
          grab = null;
          grabAuto = 0;
          clearDragProxy();
        }
      }
      layout();
      if (grab !== null) updateGrab();
    }
    stepping = false;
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
    fadePx = Math.round(region.height * 0.16);
    root.style.setProperty('--rv2-fade', `${fadePx}px`);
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
      lastFlingAt = performance.now();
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

  // the card in the hand stops at the edge of the river's fade and waits
  // there, fully visible, while the list scrolls on under the hand (owner
  // ruling 2026-11-30, the simple way)
  const holdClamp = (y: number): number => clamp(y, fadePx + cardH * 0.56, region.height - fadePx - cardH * 0.56);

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
        clearDragProxy();
        if (tap) onTap();
        layout();
        return;
      }
      const g = grab;
      grabAuto = 0;
      const n = slabs.length;
      if (g.wide) foldRing();
      const rel = wrapped() ? ((((g.gap - g.index) % n) + n) % n) : -1;
      const moved = rel >= 0 ? rel !== 0 && rel !== 1 : g.gap !== g.index && g.gap !== g.index + 1;
      if (!moved) {
        // nothing to commit: the card glides home instead of jumping there
        grabAuto = 0;
        g.mode = 'settle';
        g.target = g.index;
        g.settleStart = performance.now();
        g.committed = false;
        dragEndCb?.(g.index);
        wake();
        return;
      }
      if (rel >= 0 && g.gap === 0 && g.dir > 0) g.gap = n;
      g.mode = 'settle';
      g.target = g.gap > g.index ? g.gap - 1 : g.gap;
      // the held card keeps its old seat until the saved order holds the new
      // one (setEntries hands it over), so the field does not flicker at the drop
      g.anchorTo = wrapped() ? anchorAfterMove(g.index, g.target) : null;
      g.settleStart = performance.now();
      g.committed = true;
      reorderCb?.(g.index, g.gap);
      dragEndCb?.(g.target);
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
        grab = { id: el.dataset.id ?? '', index, pointerY: move.clientY - region.y, ownCenter: 0, gap: index, slot: slotOf(index), dir: dy > 0 ? 1 : -1, mode: 'drag', target: index, settleStart: 0, committed: false, anchorTo: null, wide: false };
      }
      if (grab === null) return;
      const localY = move.clientY - region.y;
      grab.pointerY = edgeScrub
        ? clamp(localY, cardH / 2, region.height - cardH / 2)
        : holdClamp(localY);
      grabAuto = edgeScrub
        ? edgeScrubSpeed(localY)
        : move.clientY < region.y + EDGE_SCROLL_PX
          ? -1
          : move.clientY > region.y + region.height - EDGE_SCROLL_PX
            ? 1
            : 0;
      wake();
      layout();
      updateGrab();
    };
    const finish = (): void => {
      release();
    };
    const cancel = (): void => {
      if (active) {
        const gone = grab;
        if (gone !== null && gone.wide) foldRing();
        grab = null;
        grabAuto = 0;
        clearDragProxy();
        dragEndCb?.(gone?.index ?? -1);
        restOnCard();
        wake();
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
          let push = -event.deltaY * WHEEL_GAIN;
          if (SIZED_FLING) {
            // one notch is exactly one card (owner ruling 2026-11-30): the
            // wheel's steps are counted up to a whole notch, and a notch adds
            // just the speed that coasts one slot under the decay — so any
            // number of notches travels that many cards and rests on one. A
            // fraction of a notch waits for the rest of it
            const turn = Math.sign(event.deltaY);
            if (turn !== Math.sign(wheelAcc)) wheelAcc = 0;
            wheelAcc += event.deltaY;
            let notches = 0;
            while (Math.abs(wheelAcc) >= WHEEL_NOTCH) {
              wheelAcc -= turn * WHEEL_NOTCH;
              notches += 1;
            }
            if (notches === 0) return;
            push = -turn * notches * DECAY * slotH;
          }
          // a turn that lands during a glide adds to the speed the list already
          // has, instead of throwing it away and starting over
          const carry = gliding ? glideVelocity() : velocity;
          gliding = false;
          glideArrivedCb = null;
          holdDir = 0;
          settled = false;
          velocity = clamp(carry + push, -WHEEL_MAX, WHEEL_MAX);
          lastFlingAt = performance.now();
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
    if (ghost && grab !== null && grab.mode === 'settle' && grab.committed && grab.id === slab.id) slab.ghostMix = 1;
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
        // only a visible field keeps its cards where they were and slides them
        // home; a hidden one is being dressed for its next reveal, and a
        // carried-over offset would sit frozen on it (its loop wakes on input)
        if (shown) {
          const fresh = new Map<string, number>();
          entries.forEach((entry, i) => fresh.set(entry.id, i));
          const grabbedId = grab !== null && grab.mode === 'settle' ? grab.id : null;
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
        }
        if (typeof anchor === 'number') position = newPos;
      }
      if (!(grab !== null && grab.mode === 'settle' && grab.committed)) {
        grab = null;
        grabAuto = 0;
        clearDragProxy();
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
      const g = grab;
      if (g !== null && g.mode === 'settle' && g.committed && g.target !== g.index && entries[g.target]?.id === g.id) {
        // the saved order now holds the move: the held card takes its new seat,
        // and on a ring the list takes the start that leaves every other card still
        if (wrapped() && g.anchorTo !== null) position = g.anchorTo;
        g.index = g.target;
        g.gap = g.target;
        g.anchorTo = null;
      }
      derive();
      if (commitMoved) wake();
      scheduleWarm();
    },
    scrollTo(index: number): void {
      // while a drop is settling the list belongs to the drop: a surface echoing
      // the place it read before a reload must not pull the list back
      if (grab !== null && grab.mode === 'settle') return;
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
      if (typeof partial.edgeScrub === 'boolean') edgeScrub = partial.edgeScrub;
      if (typeof partial.tableSlots === 'number') tableSlots = clamp(Math.round(partial.tableSlots), TABLE_MAX, 512);
      if (typeof partial.warmBand === 'boolean') warmEnabled = partial.warmBand;
      derive();
    },
    layoutOptions(): { ring: boolean; smallSetPin: boolean; plainEnds: boolean } {
      return { ring, smallSetPin, plainEnds };
    },
    park(): void {
      parked = true;
      clearDragProxy();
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
        dragProxyClosing = false;
        cancelWarm();
        window.cancelAnimationFrame(raf);
        raf = 0;
        velocity = 0;
        gliding = false;
        glideArrivedCb = null;
        grab = null;
        grabAuto = 0;
        clearDragProxy();
        for (const slab of slabs) slab.shift = 0;
        last = 0;
      } else {
        scheduleWarm();
      }
    },
    setDragProxyClosing(closing: boolean): void {
      dragProxyClosing = closing;
      dragLayer?.classList.toggle('rv2-drag-layer-closing', closing);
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
    onDragEnd(cb: (index: number) => void): void {
      dragEndCb = cb;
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
      clearDragProxy();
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
