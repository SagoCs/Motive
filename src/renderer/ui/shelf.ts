import { mark } from '../core/bootMarks';

export interface ShelfEntry {
  id: string;
  name: string;
  ledger: string;
  art: string | null;
  initial: string;
  icon?: string;
  ref?: string;
}

export const SHELF_MOST_PLAYED_ID = 'most:played';

export interface PageShelfDials {
  label: string;
  pivot: number;
  leanDeg: number;
  turnSpan: number;
  heightRatio: number;
  widthCap: number;
  sideScale: number;
  farScaleDrop: number;
  centerSpread: number;
  spreadSpan: number;
  fanStep: number;
  depthZ: number;
  perspectiveMult: number;
  endZone: number;
  endFloor: number;
  glideMinMs: number;
  glidePerSlotMs: number;
  glideMaxMs: number;
  shadeMax: number;
  shadeFar: number;
}

export const PAGE_SHELF_DIALS: PageShelfDials = {
  label: 'Axis Deep',
  pivot: 0.0,
  leanDeg: 68,
  turnSpan: 0.98,
  heightRatio: 0.57,
  widthCap: 0.275,
  sideScale: 0.83,
  farScaleDrop: 0.03,
  centerSpread: 0.72,
  spreadSpan: 0.66,
  fanStep: 0.15,
  depthZ: 0.28,
  perspectiveMult: 1.95,
  endZone: 1.4,
  endFloor: 1.0,
  glideMinMs: 185,
  glidePerSlotMs: 310,
  glideMaxMs: 500,
  shadeMax: 0.44,
  shadeFar: 0,
};

export interface ShelfOptions {
  id?: string;
  mode?: 'classic' | 'pages';
}

export interface ShelfRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ShelfCardState {
  id: string;
  x: number;
  scale: number;
  tilt: number;
  visible: boolean;
}

interface TransitTiming {
  fadeMs?: number;
  slideMs?: number;
  fadeGain?: number;
}

export interface ShelfHandle {
  mount(region: ShelfRegion, dpr: number): void;
  setRegion(region: ShelfRegion, dpr?: number): void;
  setEntries(
    entries: ShelfEntry[],
    focusHint?: number,
    gap?: { fromIdx: number; dir: 1 | -1; onArrived?: () => void },
  ): void;
  scrollTo(index: number): void;
  glideTo(index: number, speed?: number, maxMs?: number, onArrived?: () => void): void;
  closeGap(fromIdx: number, dir: 1 | -1, onArrived?: () => void): void;
  scrollPosition(): number;
  centerIndex(): number;
  stepTap(dir: 1 | -1, index: number): void;
  stepHold(dir: 1 | -1): void;
  stepRelease(dir?: 1 | -1): void;
  setVisible(visible: boolean): void;
  setFrozen(frozen: boolean): void;
  setWheelLocked(locked: boolean): void;
  isFrozen(): boolean;
  setSelected(id: string | null, colors?: { ledger: string; ring: string; glow: string }): void;
  setLitIds(ids: string[] | null): void;
  beginTransit(index: number, keep?: boolean, timing?: TransitTiming): void;
  beginTransitFromMotion(index: number, keep?: boolean, timing?: TransitTiming): void;
  beginReturn(index: number, onDone: () => void, fromVisible?: boolean): void;
  returnFromScene(index: number, entries: ShelfEntry[], onDone: () => void, timing?: TransitTiming): void;
  cancelTransit(): void;
  isBusy(): boolean;
  onEntryTap(cb: (id: string) => void): void;
  onEntryContext(cb: (id: string) => void): void;
  onSettle(cb: (index: number) => void): void;
  speak(id: string | null, word?: string): void;
  entryRect(id: string): DOMRect | null;
  cardsState(): ShelfCardState[];
  variant(): PageShelfDials;
  destroy(): void;
}

interface PoolSlot {
  el: HTMLDivElement;
  bloomEl: HTMLDivElement;
  faceEl: HTMLDivElement;
  imgEl: HTMLImageElement;
  initialEl: HTMLSpanElement;
  iconEl: HTMLSpanElement;
  veilEl: HTMLDivElement;
  veilWord: HTMLSpanElement;
  entryIdx: number;
  entryId: string | null;
  faceSig: string;
  artSrc: string | null;
  pendingArtSrc: string | null;
  hidden: boolean;
  centered: boolean;
  lastX: number;
  lastZ3d: number;
  lastScale: number;
  lastTilt: number;
  lastShade: number;
  lastOpacity: number;
  lastZ: number;
  lastCssVar: boolean;
  bloomUntil: number;
}

interface PagePose {
  x: number;
  xUnit: number;
  z3d: number;
  zUnit: number;
  tilt: number;
  scale: number;
  shade: number;
  opacity: number;
  zIndex: number;
  visible: boolean;
}

const POOL_HALF = 10;
const POOL_SIZE = POOL_HALF * 2 + 1;
const PAGE_SNAP_DURATION = 165;
const GLIDE_ARRIVE_SLOTS = 0.04;
const EARLY_SETTLE_SLOTS = 0.12;
const MIN_CARD = 96;
const MIN_PERSPECTIVE = 600;
const WHEEL_MAX = 18000;
const PAGE_DECAY = 6.0;
const PAGE_CRAWL = 12;
const DT_MAX = 50;
const DRAG_DEAD = 8;
const PAGE_WHEEL_QUIET = 70;
const PAGE_SETTLE_TIME = 420;
const PAGE_STEP_HOLD_SPEED = 12;
const STEP_HOLD_WATCHDOG_MS = 400;
const FAST_FLING_SLOTS_PER_SEC = 10;
const FAST_FLING_LOAD_BUDGET = 2;
const FAST_FLING_PRELOAD_SLOTS = 6;
const IDLE_WARM_RADIUS = 32;
const IDLE_WARM_START_MS = 1800;
const IDLE_WARM_STEP_MS = 70;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function computePagePose(
  dist: number,
  endDist: number,
  dials: PageShelfDials,
  cardSize: number,
  halfW: number,
): PagePose {
  const a = Math.abs(dist);
  const side = dist === 0 ? 0 : Math.sign(dist);
  const rEnd = clamp(endDist / dials.endZone, 0, 1);
  const endSmooth = rEnd * rEnd * (3 - 2 * rEnd);
  const endFactor = dials.endFloor + (1 - dials.endFloor) * endSmooth;
  const uTurn = clamp(a / dials.turnSpan, 0, 1);
  const turn = 0.5 - 0.5 * Math.cos(Math.PI * uTurn);
  const farT = clamp((a - dials.turnSpan) / 4, 0, 1);
  const effLean = dials.leanDeg * endFactor;
  const effScaleDrop = (1 - dials.sideScale) * endFactor;
  const tilt = -side * effLean * turn;
  const scale = 1 - effScaleDrop * turn - dials.farScaleDrop * farT * endFactor;
  const rad = (tilt * Math.PI) / 180;
  const spreadLift = 1 + 0.56 * (1 - endFactor);
  const baseXUnit = side * (dials.fanStep * a + dials.centerSpread * spreadLift * Math.tanh(a / dials.spreadSpan));
  const hingeUnit = -side * 0.5 * scale * dials.pivot;
  const xUnit = baseXUnit + hingeUnit * (1 - Math.cos(rad));
  const zUnit = -dials.depthZ * turn - Math.abs(hingeUnit) * 0.3 * Math.sin(Math.abs(rad));
  const x = cardSize * xUnit;
  const z3d = cardSize * zUnit;
  const shade = clamp(dials.shadeMax * turn, 0, 0.65);
  const fadeStart = Math.max(cardSize * 0.78, halfW * 0.78);
  const fadeEnd = Math.max(fadeStart + 1, halfW * 0.98);
  const edgeT = clamp((Math.abs(x) - fadeStart) / (fadeEnd - fadeStart), 0, 1);
  const distFade = clamp((7.5 - a) / 1.2, 0, 1);
  const opacity = (1 - edgeT * edgeT) * distFade;
  const zIndex = Math.max(1, 500 - Math.round(a));
  return { x, xUnit, z3d, zUnit, tilt, scale, shade, opacity, zIndex, visible: opacity > 0.005 };
}

export function createShelf(options: ShelfOptions = {}): ShelfHandle {
  const rootId = options.id ?? 'shelf';
  const dials: PageShelfDials = PAGE_SHELF_DIALS;
  let root: HTMLDivElement | null = null;
  let captionHost: HTMLDivElement | null = null;
  let world: HTMLDivElement | null = null;
  let voidEl: HTMLDivElement | null = null;
  let centerCapEl: HTMLDivElement | null = null;
  let centerCapNameEl: HTMLDivElement | null = null;
  let centerCapLedgerEl: HTMLDivElement | null = null;
  let centerCapIdx = -1;
  let entries: ShelfEntry[] = [];
  let pool: PoolSlot[] = [];
  let selectedId: string | null = null;
  let selectedColors: { ledger: string; ring: string; glow: string } | null = null;
  let litIds: Set<string> | null = null;
  let speakingId: string | null = null;
  let speakingWord = '';
  let prewarmTimer = 0;
  let prewarmGen = 0;
  const warmedUrls = new Set<string>();
  let region: ShelfRegion = { x: 0, y: 0, width: 0, height: 0 };
  let dpr = 1;
  let pxStep = 1;
  let slotW = 100;
  let cardSize = 0;
  let centerX = 0;
  let position = 0;
  let velocity = 0;
  let gliding = false;
  let glideFrom = 0;
  let glideDelta = 0;
  let glideStart = 0;
  let glideDuration = 700;
  let glideSettled = false;
  let gapClose: {
    fromIdx: number;
    dir: 1 | -1;
    startMs: number;
    durMs: number;
    rem: number;
    onDone: (() => void) | null;
  } | null = null;
  let glideArriveCb: (() => void) | null = null;
  let raf = 0;
  let last = 0;
  let shown = false;
  let frozen = false;
  let wheelLocked = false;
  let hideTimer = 0;
  let resting = true;
  let draggingNow = false;
  let lastWheelAt = 0;
  let tapCb: ((id: string) => void) | null = null;
  let contextCb: ((id: string) => void) | null = null;
  let settleCb: ((index: number) => void) | null = null;
  let holdDir = 0;
  let keyHeldDir: 0 | 1 | -1 = 0;
  let lastHoldAt = 0;
  let staggerOnNextLayout = false;

  const maxIndex = (): number => Math.max(0, entries.length - 1);

  const anchorOf = (): number => (entries.length === 0 ? 0 : clamp(position, 0, entries.length - 1));

  const centerIndexNow = (): number => (entries.length > 0 ? clamp(Math.round(anchorOf()), 0, entries.length - 1) : 0);

  const pageEndDist = (anchor: number, count: number): number =>
    count <= 1 ? 0 : Math.min(anchor, count - 1 - anchor);

  const pageArtTransform = (xUnit: number, zUnit: number, tilt: number, scale: number): string =>
    `perspective(var(--shelf-persp)) translate3d(calc(var(--card-size) * ${xUnit.toFixed(5)}), 0, calc(var(--card-size) * ${zUnit.toFixed(5)})) rotateY(${tilt.toFixed(3)}deg) scale(${scale.toFixed(4)})`;

  const cancelIdlePrewarm = (): void => {
    ++prewarmGen;
    if (prewarmTimer !== 0) {
      window.clearTimeout(prewarmTimer);
      prewarmTimer = 0;
    }
  };

  const scheduleIdlePrewarm = (delayMs = IDLE_WARM_START_MS): void => {
    cancelIdlePrewarm();
    if (!shown || frozen || !resting || document.hidden || entries.length === 0) return;
    const myGen = prewarmGen;
    const center = centerIndexNow();
    const queue: string[] = [];
    for (let step = 1; step <= IDLE_WARM_RADIUS; step += 1) {
      const right = entries[center + step];
      if (right !== undefined && right.art !== null && !warmedUrls.has(right.art)) {
        queue.push(right.art);
      }
      const left = entries[center - step];
      if (left !== undefined && left.art !== null && !warmedUrls.has(left.art)) {
        queue.push(left.art);
      }
    }
    if (queue.length === 0) return;
    let cursor = 0;
    const pump = (): void => {
      prewarmTimer = 0;
      if (myGen !== prewarmGen || !shown || frozen || !resting || document.hidden) return;
      while (cursor < queue.length && warmedUrls.has(queue[cursor]!)) cursor += 1;
      if (cursor >= queue.length) return;
      const url = queue[cursor++]!;
      warmedUrls.add(url);
      void fetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .catch(() => null)
        .finally(() => {
          if (myGen !== prewarmGen || !shown || frozen || !resting || document.hidden) return;
          if (cursor < queue.length) {
            prewarmTimer = window.setTimeout(pump, IDLE_WARM_STEP_MS);
          }
        });
    };
    prewarmTimer = window.setTimeout(pump, delayMs);
  };

  const syncCenterCaption = (index: number, force = false): void => {
    if (centerCapEl === null || centerCapNameEl === null || centerCapLedgerEl === null) return;
    const entry = entries[index];
    if (entry === undefined || entry.id === 'add:music') {
      centerCapIdx = -1;
      centerCapEl.classList.add('empty');
      centerCapNameEl.textContent = '';
      centerCapLedgerEl.textContent = '';
      return;
    }
    centerCapEl.classList.remove('empty');
    if (force || centerCapIdx !== index || centerCapNameEl.textContent !== entry.name || centerCapLedgerEl.textContent !== entry.ledger) {
      centerCapIdx = index;
      centerCapNameEl.textContent = entry.name;
      centerCapLedgerEl.textContent = entry.ledger;
    }
    if (selectedColors !== null && entry.id === selectedId) {
      centerCapLedgerEl.style.color = selectedColors.ledger;
    } else if (entry.id !== selectedId) {
      centerCapLedgerEl.style.color = '';
    }
    centerCapLedgerEl.style.display = entry.ledger !== '' ? '' : 'none';
  };

  const flushSlotArt = (slot: PoolSlot): void => {
    if (slot.pendingArtSrc === null) return;
    const src = slot.pendingArtSrc;
    slot.pendingArtSrc = null;
    slot.artSrc = src;
    warmedUrls.add(src);
    mark('face-requested');
    slot.imgEl.src = src;
  };

  const setSlotHidden = (slot: PoolSlot, hidden: boolean): void => {
    if (slot.hidden === hidden) return;
    slot.hidden = hidden;
    slot.el.style.visibility = hidden ? 'hidden' : '';
    if (hidden) {
      slot.el.classList.remove('shelf-enter');
      slot.lastX = NaN;
      slot.lastOpacity = 0;
    }
  };

  const unbindSlot = (slot: PoolSlot): void => {
    slot.entryIdx = -1;
    slot.entryId = null;
    slot.faceSig = '';
    slot.artSrc = null;
    slot.pendingArtSrc = null;
    slot.imgEl.removeAttribute('src');
    slot.imgEl.style.display = 'none';
    slot.initialEl.style.display = 'none';
    slot.iconEl.style.display = 'none';
    slot.el.dataset.index = '';
    slot.el.dataset.id = '';
    slot.el.classList.remove('selected', 'centered', 'dimmed', 'speaking', 'shelf-enter');
    slot.centered = false;
    slot.bloomEl.style.boxShadow = '';
    slot.veilEl.classList.remove('speaking');
    slot.el.style.transition = '';
    setSlotHidden(slot, true);
  };

  const applySlotFace = (slot: PoolSlot, entry: ShelfEntry, fastFling: boolean): void => {
    const faceSig = `${entry.art ?? ''}|${entry.icon ?? ''}|${entry.initial}`;
    if (slot.faceSig === faceSig) {
      if (!fastFling && slot.pendingArtSrc !== null) flushSlotArt(slot);
      return;
    }
    slot.faceSig = faceSig;
    slot.el.classList.toggle('shelf-card-plain', entry.art === null);
    if (entry.art !== null) {
      slot.initialEl.style.display = 'none';
      slot.iconEl.style.display = 'none';
      slot.imgEl.style.display = '';
      if (slot.artSrc !== entry.art) {
        if (!fastFling || warmedUrls.has(entry.art)) {
          slot.pendingArtSrc = null;
          slot.artSrc = entry.art;
          warmedUrls.add(entry.art);
          mark('face-requested');
          slot.imgEl.src = entry.art;
        } else {
          slot.imgEl.removeAttribute('src');
          slot.artSrc = null;
          slot.pendingArtSrc = entry.art;
        }
      } else {
        slot.pendingArtSrc = null;
      }
    } else if (entry.icon !== undefined) {
      slot.imgEl.style.display = 'none';
      slot.imgEl.removeAttribute('src');
      slot.artSrc = null;
      slot.pendingArtSrc = null;
      slot.initialEl.style.display = 'none';
      slot.iconEl.innerHTML = entry.icon;
      slot.iconEl.style.display = '';
    } else {
      slot.imgEl.style.display = 'none';
      slot.imgEl.removeAttribute('src');
      slot.artSrc = null;
      slot.pendingArtSrc = null;
      slot.iconEl.style.display = 'none';
      slot.initialEl.textContent = entry.initial;
      slot.initialEl.style.display = '';
    }
  };

  const syncSlotMeta = (slot: PoolSlot, entry: ShelfEntry): void => {
    const isSel = selectedId !== null && entry.id === selectedId;
    if (isSel) {
      slot.bloomUntil = Infinity;
      if (selectedColors !== null) {
        const nextShadow = `0 0 0 1px ${selectedColors.ring}, 0 0 34px ${selectedColors.glow}`;
        if (slot.bloomEl.style.boxShadow !== nextShadow) {
          slot.bloomEl.style.boxShadow = nextShadow;
          if (!slot.centered || !slot.el.classList.contains('selected')) {
            void slot.bloomEl.offsetWidth;
          }
        }
      }
    } else if (slot.bloomUntil === Infinity) {
      slot.bloomUntil = 0;
    }
    slot.el.classList.toggle('selected', isSel);
    slot.el.classList.toggle('dimmed', litIds !== null && !litIds.has(entry.id));
    const isSpeaking = speakingId !== null && entry.id === speakingId;
    slot.el.classList.toggle('speaking', isSpeaking);
    slot.veilEl.classList.toggle('speaking', isSpeaking);
    if (isSpeaking) slot.veilWord.textContent = speakingWord;
  };

  const bindSlot = (
    slot: PoolSlot,
    entry: ShelfEntry,
    idx: number,
    fastFling: boolean,
    staggerDist: number | null,
  ): void => {
    const changedId = slot.entryId !== entry.id;
    slot.entryIdx = idx;
    slot.entryId = entry.id;
    slot.el.dataset.index = String(idx);
    slot.el.dataset.id = entry.id;
    if (changedId) {
      slot.el.style.transition = '';
      slot.lastX = NaN;
      slot.lastZ3d = NaN;
      slot.lastScale = NaN;
      slot.lastTilt = NaN;
      slot.lastShade = NaN;
      slot.lastOpacity = NaN;
      slot.lastZ = -1;
      slot.lastCssVar = false;
      slot.bloomUntil = 0;
      slot.centered = false;
      slot.el.classList.remove('centered');
      slot.bloomEl.style.boxShadow = '';
      if (staggerDist !== null && staggerDist <= 8) {
        slot.el.classList.remove('shelf-enter');
        slot.el.style.animationDelay = `${Math.min(staggerDist * 28, 240)}ms`;
        void slot.el.offsetWidth;
        slot.el.classList.add('shelf-enter');
      } else {
        slot.el.classList.remove('shelf-enter');
        slot.el.style.animationDelay = '';
      }
    }
    applySlotFace(slot, entry, fastFling);
    syncSlotMeta(slot, entry);
  };

  const buildPoolSlot = (host: HTMLDivElement): PoolSlot => {
    const el = document.createElement('div');
    el.className = 'shelf-card near';
    el.style.visibility = 'hidden';
    const bloom = document.createElement('div');
    bloom.className = 'shelf-bloom';
    bloom.style.transformOrigin = '50% 50%';
    const face = document.createElement('div');
    face.className = 'shelf-face';
    face.style.transformOrigin = '50% 50%';
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.style.display = 'none';
    img.addEventListener('load', () => mark('face-loaded'));
    img.addEventListener('error', () => mark('face-error'));
    const initial = document.createElement('span');
    initial.className = 'shelf-initial';
    initial.style.display = 'none';
    const icon = document.createElement('span');
    icon.className = 'shelf-icon';
    icon.style.display = 'none';
    const veil = document.createElement('div');
    veil.className = 'shelf-veil';
    const veilWord = document.createElement('span');
    veilWord.className = 'shelf-veil-word';
    veil.append(veilWord);
    face.append(img, initial, icon, veil);
    el.append(bloom, face);
    host.append(el);
    const slot: PoolSlot = {
      el,
      bloomEl: bloom,
      faceEl: face,
      imgEl: img,
      initialEl: initial,
      iconEl: icon,
      veilEl: veil,
      veilWord,
      entryIdx: -1,
      entryId: null,
      faceSig: '',
      artSrc: null,
      pendingArtSrc: null,
      hidden: true,
      centered: false,
      lastX: NaN,
      lastZ3d: NaN,
      lastScale: NaN,
      lastTilt: NaN,
      lastShade: NaN,
      lastOpacity: NaN,
      lastZ: -1,
      lastCssVar: false,
      bloomUntil: 0,
    };
    face.addEventListener('pointerdown', (event) => {
      beginPan(event, face, () => {
        if (tapCb !== null && slot.entryId !== null) tapCb(slot.entryId);
      });
    });
    face.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (contextCb !== null && slot.entryId !== null) contextCb(slot.entryId);
    });
    return slot;
  };

  const ensurePool = (): void => {
    if (world === null || pool.length > 0) return;
    for (let i = 0; i < POOL_SIZE; i += 1) {
      pool.push(buildPoolSlot(world));
    }
  };

  const layout = (): void => {
    if (world === null) return;
    const count = entries.length;
    if (count === 0) {
      for (const slot of pool) unbindSlot(slot);
      syncCenterCaption(0);
      return;
    }
    ensurePool();
    const anchor = anchorOf();
    const center = clamp(Math.round(anchor), 0, count - 1);
    const winLo = Math.max(0, center - POOL_HALF);
    const winHi = Math.min(count - 1, center + POOL_HALF);
    const endDist = pageEndDist(anchor, count);
    const halfW = region.width / 2;
    const now = performance.now();
    const useCssVar = resting && !draggingNow;
    const persp = Math.max(MIN_PERSPECTIVE, Math.round(cardSize * dials.perspectiveMult * 10) / 10);
    const slotsPerSec = Math.abs(velocity) / Math.max(1, slotW);
    const fastFling =
      !resting &&
      (holdDir !== 0 ||
        slotsPerSec > FAST_FLING_SLOTS_PER_SEC ||
        (gliding && Math.abs(glideDelta) > 3));
    const allowStagger = staggerOnNextLayout;
    staggerOnNextLayout = false;

    const assigned = new Map<number, PoolSlot>();
    const free: PoolSlot[] = [];
    for (const slot of pool) {
      if (
        slot.entryIdx >= winLo &&
        slot.entryIdx <= winHi &&
        slot.entryId !== null &&
        entries[slot.entryIdx]?.id === slot.entryId
      ) {
        assigned.set(slot.entryIdx, slot);
        if (!fastFling && slot.pendingArtSrc !== null) flushSlotArt(slot);
      } else {
        free.push(slot);
      }
    }

    for (let idx = winLo; idx <= winHi; idx += 1) {
      if (assigned.has(idx)) continue;
      const slot = free.pop();
      if (slot === undefined) break;
      const entry = entries[idx]!;
      bindSlot(slot, entry, idx, fastFling, allowStagger ? Math.abs(idx - center) : null);
      assigned.set(idx, slot);
    }

    for (const slot of free) {
      unbindSlot(slot);
    }

    const gapOffset = (cardIdx: number): number => {
      if (gapClose === null) return 0;
      if (gapClose.dir === 1) return cardIdx >= gapClose.fromIdx ? gapClose.rem : 0;
      return cardIdx <= gapClose.fromIdx ? -gapClose.rem : 0;
    };

    for (let idx = winLo; idx <= winHi; idx += 1) {
      const slot = assigned.get(idx);
      if (slot === undefined) continue;
      const dist = idx - anchor + gapOffset(idx);
      const pose = computePagePose(dist, endDist, dials, cardSize, halfW);
      if (!pose.visible) {
        if (slot.centered) {
          slot.centered = false;
          slot.el.classList.remove('centered');
        }
        setSlotHidden(slot, true);
        continue;
      }
      setSlotHidden(slot, false);
      const isCentered = Math.abs(dist) < 0.35;
      if (isCentered !== slot.centered) {
        slot.centered = isCentered;
        slot.el.classList.toggle('centered', isCentered);
        if (slot.entryId === selectedId) {
          if (isCentered) {
            slot.bloomUntil = Infinity;
            if (slot.bloomEl.style.transform !== slot.faceEl.style.transform) {
              slot.bloomEl.style.transform = slot.faceEl.style.transform;
            }
          } else {
            slot.bloomUntil = now + 160;
          }
        }
      }
      const xStep = Math.round(pose.x / pxStep) * pxStep;
      const zStep = Math.round(pose.z3d / pxStep) * pxStep;
      const tiltVal = useCssVar ? pose.tilt : Math.round(pose.tilt * 10) / 10;
      const scaleVal = useCssVar ? pose.scale : Math.round(pose.scale * 500) / 500;
      if (
        xStep !== slot.lastX ||
        zStep !== slot.lastZ3d ||
        scaleVal !== slot.lastScale ||
        tiltVal !== slot.lastTilt ||
        useCssVar !== slot.lastCssVar
      ) {
        slot.lastX = xStep;
        slot.lastZ3d = zStep;
        slot.lastScale = scaleVal;
        slot.lastTilt = tiltVal;
        slot.lastCssVar = useCssVar;
        const art = useCssVar
          ? pageArtTransform(pose.xUnit, pose.zUnit, pose.tilt, pose.scale)
          : `perspective(${persp}px) translate3d(${xStep.toFixed(2)}px, 0, ${zStep.toFixed(2)}px) rotateY(${tiltVal.toFixed(1)}deg) scale(${scaleVal.toFixed(3)})`;
        slot.faceEl.style.transform = art;
        if ((slot.entryId === selectedId && slot.centered) || now < slot.bloomUntil) {
          slot.bloomEl.style.transform = art;
        }
      }
      const shadeQ = Math.round(pose.shade * 50) / 50;
      if (shadeQ !== slot.lastShade) {
        slot.lastShade = shadeQ;
        slot.faceEl.style.filter = shadeQ <= 0.01 ? '' : `brightness(${(1 - shadeQ).toFixed(2)})`;
      }
      const opQ = Math.round(pose.opacity * 50) / 50;
      if (opQ !== slot.lastOpacity) {
        slot.lastOpacity = opQ;
        slot.el.style.opacity = opQ.toFixed(2);
      }
      if (pose.zIndex !== slot.lastZ) {
        slot.lastZ = pose.zIndex;
        slot.el.style.zIndex = String(pose.zIndex);
      }
    }

    if (fastFling) {
      let budget = FAST_FLING_LOAD_BUDGET;
      for (let step = 0; step <= FAST_FLING_PRELOAD_SLOTS && budget > 0; step += 1) {
        const right = assigned.get(center + step);
        if (right !== undefined && right.pendingArtSrc !== null) {
          flushSlotArt(right);
          budget -= 1;
        }
        if (step > 0 && budget > 0) {
          const left = assigned.get(center - step);
          if (left !== undefined && left.pendingArtSrc !== null) {
            flushSlotArt(left);
            budget -= 1;
          }
        }
      }
    }

    syncCenterCaption(center);
  };

  const wake = (): void => {
    if (frozen) return;
    cancelIdlePrewarm();
    resting = false;
    if (!shown || raf !== 0) return;
    last = 0;
    raf = window.requestAnimationFrame(step);
  };

  const startGlide = (target: number, duration: number): void => {
    const from = position;
    const delta = target - from;
    if (Math.abs(delta) < 1e-4) {
      settleCb?.(centerIndexNow());
      return;
    }
    glideFrom = from;
    glideDelta = delta;
    glideStart = performance.now();
    glideDuration = duration;
    glideSettled = false;
    gliding = true;
    velocity = 0;
    wake();
  };

  const snapTarget = (predicted: number): number => {
    const n = entries.length;
    if (n === 0) return 0;
    const base = clamp(predicted, 0, maxIndex());
    if (litIds === null || litIds.size === 0 || litIds.size >= n) return Math.round(base);
    let best = Math.round(base);
    let bestDist = Infinity;
    for (let i = 0; i < n; i += 1) {
      if (!litIds.has(entries[i]!.id)) continue;
      const d = Math.abs(i - base);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    }
    return best;
  };

  const forwardSnapTarget = (pos: number, dir: number): number => {
    const n = entries.length;
    if (n === 0) return 0;
    const raw = dir > 0 ? Math.ceil(pos - 1e-4) : Math.floor(pos + 1e-4);
    const base = clamp(raw, 0, maxIndex());
    if (litIds === null || litIds.size === 0 || litIds.size >= n) return base;
    let best = -1;
    let bestDist = Infinity;
    for (let i = 0; i < n; i += 1) {
      if (!litIds.has(entries[i]!.id)) continue;
      const d = i - pos;
      if ((dir > 0 && d >= -1e-4) || (dir < 0 && d <= 1e-4)) {
        const ad = Math.abs(d);
        if (ad < bestDist) {
          bestDist = ad;
          best = i;
        }
      }
    }
    return best >= 0 ? best : snapTarget(pos);
  };

  const releaseHold = (): void => {
    const dir = holdDir;
    keyHeldDir = 0;
    if (dir === 0) return;
    holdDir = 0;
    resting = false;
    const target = forwardSnapTarget(position, dir);
    const travel = Math.abs(target - position);
    const dur = clamp(travel * dials.glidePerSlotMs, PAGE_SNAP_DURATION, dials.glidePerSlotMs);
    startGlide(target, dur);
  };

  const settleToMomentum = (): void => {
    const predicted = position + velocity / (PAGE_DECAY * slotW);
    const target = snapTarget(predicted);
    const travel = Math.abs(target - position);
    const duration = clamp(travel * dials.glidePerSlotMs, PAGE_SNAP_DURATION, PAGE_SETTLE_TIME);
    velocity = 0;
    startGlide(target, duration);
  };

  const step = (ts: number): void => {
    raf = 0;
    if (frozen) {
      last = 0;
      return;
    }
    const dtMs = last === 0 ? 16 : Math.min(DT_MAX, ts - last);
    last = ts;
    const dt = dtMs / 1000;
    let moving = false;
    let earlySettle = false;
    if (entries.length > 0) {
      if (gapClose !== null) {
        const t = Math.min(1, (ts - gapClose.startMs) / gapClose.durMs);
        gapClose.rem = Math.pow(1 - t, 4);
        if (t >= 1) {
          const done = gapClose.onDone;
          gapClose = null;
          done?.();
        } else {
          moving = true;
        }
      } else if (holdDir !== 0) {
        if (performance.now() - lastHoldAt > STEP_HOLD_WATCHDOG_MS) {
          releaseHold();
          moving = gliding;
        } else {
          position += holdDir * PAGE_STEP_HOLD_SPEED * dt;
          if ((position <= 0 && holdDir < 0) || (position >= maxIndex() && holdDir > 0)) {
            position = clamp(position, 0, maxIndex());
            holdDir = 0;
            keyHeldDir = 0;
            moving = false;
          } else {
            moving = true;
          }
        }
      } else if (gliding) {
        const t = Math.min(1, (ts - glideStart) / glideDuration);
        const remFrac = Math.pow(1 - t, 4);
        position = glideFrom + glideDelta * (1 - remFrac);
        const remSlots = Math.abs(glideDelta) * remFrac;
        if (t >= 1) {
          gliding = false;
          velocity = 0;
          if (glideArriveCb !== null) {
            const arrive = glideArriveCb;
            glideArriveCb = null;
            arrive();
          }
          if (
            keyHeldDir !== 0 &&
            ((keyHeldDir > 0 && position < maxIndex()) || (keyHeldDir < 0 && position > 0))
          ) {
            holdDir = keyHeldDir;
            lastHoldAt = performance.now();
            moving = true;
          } else {
            keyHeldDir = 0;
          }
        } else {
          moving = true;
          if (glideArriveCb !== null && remSlots <= GLIDE_ARRIVE_SLOTS) {
            const arrive = glideArriveCb;
            glideArriveCb = null;
            arrive();
          }
          if (!glideSettled && keyHeldDir === 0 && remSlots <= EARLY_SETTLE_SLOTS) {
            earlySettle = true;
          }
        }
      } else if (velocity !== 0) {
        if (ts - lastWheelAt > PAGE_WHEEL_QUIET) {
          settleToMomentum();
          moving = gliding;
        } else {
          velocity *= Math.exp(-PAGE_DECAY * dt);
          position += (velocity * dt) / slotW;
          if (Math.abs(velocity) < PAGE_CRAWL) {
            velocity = 0;
            startGlide(snapTarget(position), PAGE_SNAP_DURATION);
            moving = gliding;
          } else moving = true;
        }
      }
      const clamped = clamp(position, 0, maxIndex());
      if (clamped !== position) {
        position = clamped;
        if ((position <= 0 && velocity < 0) || (position >= maxIndex() && velocity > 0)) {
          velocity = 0;
          moving = false;
        }
      }
      layout();
      if (earlySettle) {
        glideSettled = true;
        settleCb?.(centerIndexNow());
      }
    }
    if (moving || gliding) raf = window.requestAnimationFrame(step);
    else {
      const alreadySettled = glideSettled;
      glideSettled = false;
      resting = true;
      layout();
      last = 0;
      if (!alreadySettled) settleCb?.(centerIndexNow());
      scheduleIdlePrewarm(900);
    }
  };

  const derive = (): void => {
    if (root === null || world === null) return;
    pxStep = 1 / Math.max(1, dpr);
    cardSize = Math.max(
      MIN_CARD,
      Math.min(
        Math.floor(region.height * dials.heightRatio * dpr) / dpr,
        Math.floor(region.width * dials.widthCap * dpr) / dpr,
      ),
    );
    slotW = Math.max(80, cardSize * (dials.fanStep + dials.centerSpread / dials.spreadSpan));
    centerX = region.width / 2;
    world.style.perspective = 'none';
    for (const slot of pool) {
      slot.lastX = NaN;
      slot.lastZ3d = NaN;
      slot.lastScale = NaN;
      slot.lastTilt = NaN;
      slot.lastShade = NaN;
      slot.lastOpacity = NaN;
      slot.lastZ = -1;
      slot.lastCssVar = false;
    }
    layout();
  };

  const beginPan = (event: PointerEvent, el: HTMLDivElement, onTap: (() => void) | null): void => {
    if (!shown || frozen || event.button !== 0) return;
    const startX = event.clientX;
    const startPos = clamp(position, 0, maxIndex());
    let dragging = false;
    let panRaf = 0;
    const samples: Array<{ t: number; x: number }> = [];
    try {
      el.setPointerCapture(event.pointerId);
    } catch {
      return;
    }
    const flushPan = (): void => {
      panRaf = 0;
      if (dragging) layout();
    };
    const onMove = (move: PointerEvent): void => {
      const dx = move.clientX - startX;
      const now = performance.now();
      samples.push({ t: now, x: move.clientX });
      while (samples.length > 2 && now - (samples[0]?.t ?? 0) > 100) samples.shift();
      if (!dragging) {
        if (Math.abs(dx) < DRAG_DEAD) return;
        cancelIdlePrewarm();
        dragging = true;
        draggingNow = true;
        resting = false;
        gliding = false;
        glideArriveCb = null;
        velocity = 0;
        holdDir = 0;
        keyHeldDir = 0;
      }
      position = clamp(startPos - dx / slotW, 0, maxIndex());
      if (panRaf === 0) panRaf = window.requestAnimationFrame(flushPan);
    };
    const detach = (): void => {
      if (panRaf !== 0) {
        window.cancelAnimationFrame(panRaf);
        panRaf = 0;
      }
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
      draggingNow = false;
      const first = samples[0];
      const lastSample = samples[samples.length - 1];
      if (first !== undefined && lastSample !== undefined && lastSample.t > first.t) {
        velocity = clamp(((first.x - lastSample.x) / (lastSample.t - first.t)) * 1000, -WHEEL_MAX, WHEEL_MAX);
      }
      if ((position <= 0 && velocity < 0) || (position >= maxIndex() && velocity > 0)) {
        velocity = 0;
      }
      if (Math.abs(velocity) < PAGE_CRAWL) {
        velocity = 0;
        const target = snapTarget(position);
        if (Math.abs(target - position) < 1e-4) {
          resting = true;
          layout();
          settleCb?.(centerIndexNow());
          return;
        }
        startGlide(target, PAGE_SNAP_DURATION);
      } else {
        settleToMomentum();
      }
      wake();
    };
    const cancel = (): void => {
      detach();
      if (dragging) {
        draggingNow = false;
        velocity = 0;
        wake();
      }
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', cancel);
  };

  const bindInput = (): void => {
    if (root === null || voidEl === null) return;
    root.addEventListener(
      'wheel',
      (event) => {
        if (!shown || frozen || wheelLocked) return;
        event.preventDefault();
        const impulse = -event.deltaY * (slotW * 0.032);
        const nextVel = clamp(velocity + impulse, -WHEEL_MAX, WHEEL_MAX);
        if ((position <= 0 && nextVel < 0) || (position >= maxIndex() && nextVel > 0)) {
          velocity = 0;
          gliding = false;
          glideArriveCb = null;
          holdDir = 0;
          return;
        }
        gliding = false;
        glideArriveCb = null;
        holdDir = 0;
        keyHeldDir = 0;
        lastWheelAt = performance.now();
        velocity = nextVel;
        wake();
      },
      { passive: false },
    );
    voidEl.addEventListener('pointerdown', (event) => {
      beginPan(event, voidEl as HTMLDivElement, null);
    });
  };

  return {
    mount(next: ShelfRegion, nextDpr: number): void {
      if (root === null || world === null || voidEl === null) {
        root = document.createElement('div');
        root.id = rootId;
        root.classList.add('shelf-pages');
        root.hidden = true;
        voidEl = document.createElement('div');
        voidEl.className = 'shelf-void';
        world = document.createElement('div');
        world.className = 'shelf-world';
        root.append(voidEl, world);
        captionHost = document.createElement('div');
        captionHost.id = 'shelf-caption-host';
        captionHost.hidden = true;
        centerCapEl = document.createElement('div');
        centerCapEl.className = 'shelf-center-caption';
        centerCapNameEl = document.createElement('div');
        centerCapNameEl.className = 'shelf-name';
        centerCapLedgerEl = document.createElement('div');
        centerCapLedgerEl.className = 'shelf-ledger';
        centerCapEl.append(centerCapNameEl, centerCapLedgerEl);
        captionHost.append(centerCapEl);
        document.body.append(root);
        document.body.append(captionHost);
        ensurePool();
        bindInput();
      }
      dpr = nextDpr;
      region = next;
      derive();
    },
    setRegion(next: ShelfRegion, nextDpr?: number): void {
      if (root === null) return;
      region = next;
      if (typeof nextDpr === 'number') dpr = nextDpr;
      derive();
    },
    setEntries(
      nextEntries: ShelfEntry[],
      focusHint?: number,
      gap?: { fromIdx: number; dir: 1 | -1; onArrived?: () => void },
    ): void {
      if (world === null) return;
      gapClose = null;
      const hadEntries = entries.length > 0;
      entries = nextEntries.slice();
      const idxById = new Map<string, number>();
      for (let i = 0; i < entries.length; i += 1) {
        idxById.set(entries[i]!.id, i);
      }
      position = focusHint !== undefined ? clamp(focusHint, 0, maxIndex()) : clamp(position, 0, maxIndex());
      if (selectedId !== null && !idxById.has(selectedId)) selectedId = null;
      let keptAny = false;
      for (const slot of pool) {
        if (slot.entryId === null) continue;
        const nextIdx = idxById.get(slot.entryId);
        if (nextIdx === undefined) {
          unbindSlot(slot);
        } else {
          keptAny = true;
          slot.entryIdx = nextIdx;
          slot.el.dataset.index = String(nextIdx);
          applySlotFace(slot, entries[nextIdx]!, false);
          syncSlotMeta(slot, entries[nextIdx]!);
        }
      }
      staggerOnNextLayout = (!hadEntries || !keptAny) && entries.length > 0;
      centerCapIdx = -1;
      if (gap !== undefined) {
        gliding = false;
        glideArriveCb = null;
        velocity = 0;
        holdDir = 0;
        if (entries.length === 0 || document.documentElement.classList.contains('no-motion')) {
          derive();
          gap.onArrived?.();
          scheduleIdlePrewarm();
          return;
        }
        gapClose = {
          fromIdx: gap.fromIdx,
          dir: gap.dir,
          startMs: performance.now(),
          durMs: dials.glideMinMs,
          rem: 1,
          onDone: gap.onArrived ?? null,
        };
        resting = false;
        derive();
        if (raf === 0 && !frozen) {
          last = 0;
          raf = window.requestAnimationFrame(step);
        }
        return;
      }
      derive();
      scheduleIdlePrewarm();
    },
    scrollTo(index: number): void {
      gapClose = null;
      gliding = false;
      glideArriveCb = null;
      velocity = 0;
      holdDir = 0;
      keyHeldDir = 0;
      resting = true;
      position = clamp(index, 0, maxIndex());
      layout();
      settleCb?.(centerIndexNow());
    },
    glideTo(index: number, speed = 1, maxMs = 1400, onArrived?: () => void): void {
      gapClose = null;
      const target = clamp(index, 0, maxIndex());
      const travel = Math.abs(target - position);
      glideArriveCb = null;
      const dur = clamp(
        (travel * dials.glidePerSlotMs) / speed,
        dials.glideMinMs / Math.max(1, Math.sqrt(speed)),
        Math.min(maxMs, dials.glideMaxMs),
      );
      startGlide(target, dur);
      if (onArrived === undefined) return;
      if (!gliding) {
        onArrived();
        return;
      }
      glideArriveCb = onArrived;
    },
    closeGap(fromIdx: number, dir: 1 | -1, onArrived?: () => void): void {
      gliding = false;
      glideArriveCb = null;
      velocity = 0;
      holdDir = 0;
      if (entries.length === 0 || document.documentElement.classList.contains('no-motion')) {
        gapClose = null;
        layout();
        onArrived?.();
        return;
      }
      gapClose = {
        fromIdx,
        dir,
        startMs: performance.now(),
        durMs: dials.glideMinMs,
        rem: 1,
        onDone: onArrived ?? null,
      };
      resting = false;
      layout();
      if (raf === 0 && !frozen) {
        last = 0;
        raf = window.requestAnimationFrame(step);
      }
    },
    beginTransitFromMotion(): void {},
    scrollPosition(): number {
      return position;
    },
    centerIndex(): number {
      return centerIndexNow();
    },
    stepTap(dir: 1 | -1, index: number): void {
      if (!shown || frozen || entries.length === 0) return;
      keyHeldDir = dir;
      gapClose = null;
      const target = clamp(index, 0, maxIndex());
      const travel = Math.abs(target - position);
      glideArriveCb = null;
      const dur = clamp(
        travel * dials.glidePerSlotMs,
        dials.glideMinMs,
        dials.glideMaxMs,
      );
      startGlide(target, dur);
    },
    stepHold(dir: 1 | -1): void {
      if (!shown || frozen || entries.length === 0) return;
      if ((position <= 0 && dir < 0) || (position >= maxIndex() && dir > 0)) return;
      keyHeldDir = dir;
      holdDir = dir;
      lastHoldAt = performance.now();
      gliding = false;
      glideArriveCb = null;
      velocity = 0;
      resting = false;
      wake();
    },
    stepRelease(dir?: 1 | -1): void {
      if (dir === undefined || keyHeldDir === dir) keyHeldDir = 0;
      if (holdDir === 0) return;
      if (dir !== undefined && holdDir !== dir) return;
      releaseHold();
    },
    setVisible(visible: boolean): void {
      shown = visible;
      if (root !== null) {
        if (visible) {
          if (hideTimer !== 0) {
            window.clearTimeout(hideTimer);
            hideTimer = 0;
          }
          root.hidden = false;
          if (captionHost !== null) captionHost.hidden = false;
        } else if (!root.hidden) {
          hideTimer = window.setTimeout(() => {
            hideTimer = 0;
            if (!shown && root !== null) {
              root.hidden = true;
              if (captionHost !== null) captionHost.hidden = true;
            }
          }, 850);
        }
      }
      root?.classList.toggle('on', visible);
      captionHost?.classList.toggle('on', visible);
      if (!visible) {
        cancelIdlePrewarm();
        window.cancelAnimationFrame(raf);
        raf = 0;
        velocity = 0;
        gliding = false;
        glideArriveCb = null;
        holdDir = 0;
        keyHeldDir = 0;
        draggingNow = false;
        resting = true;
        last = 0;
      } else {
        layout();
        scheduleIdlePrewarm();
      }
    },
    setWheelLocked(locked: boolean): void {
      wheelLocked = locked;
    },
    setFrozen(next: boolean): void {
      if (frozen === next) return;
      frozen = next;
      root?.classList.toggle('shelf-frozen', next);
      if (next) {
        cancelIdlePrewarm();
        window.cancelAnimationFrame(raf);
        raf = 0;
        velocity = 0;
        gliding = false;
        glideArriveCb = null;
        holdDir = 0;
        keyHeldDir = 0;
        draggingNow = false;
        resting = true;
        last = 0;
      } else {
        layout();
        scheduleIdlePrewarm();
      }
    },
    isFrozen(): boolean {
      return frozen;
    },
    setSelected(id: string | null, colors?: { ledger: string; ring: string; glow: string }): void {
      const prevId = selectedId;
      selectedId = id;
      if (colors !== undefined) selectedColors = colors;
      else if (id === null) selectedColors = null;
      const now = performance.now();
      for (const slot of pool) {
        if (slot.entryId === null) continue;
        if (slot.entryId === prevId && prevId !== id) {
          slot.el.classList.remove('selected');
          slot.bloomUntil = now + 160;
        }
        if (slot.entryId === id) {
          const alreadyShowing = prevId === id && slot.centered && slot.el.classList.contains('selected');
          if (selectedColors !== null) {
            const nextShadow = `0 0 0 1px ${selectedColors.ring}, 0 0 34px ${selectedColors.glow}`;
            if (slot.bloomEl.style.boxShadow !== nextShadow) {
              slot.bloomEl.style.boxShadow = nextShadow;
              if (!alreadyShowing) void slot.bloomEl.offsetWidth;
            }
          }
          slot.el.classList.add('selected');
          slot.bloomUntil = slot.centered ? Infinity : 0;
          if (slot.bloomEl.style.transform !== slot.faceEl.style.transform) {
            slot.bloomEl.style.transform = slot.faceEl.style.transform;
          }
        }
      }
      if (centerCapLedgerEl !== null && selectedColors !== null) {
        centerCapLedgerEl.style.color = selectedColors.ledger;
      }
    },
    setLitIds(ids: string[] | null): void {
      litIds = ids !== null && ids.length > 0 ? new Set(ids) : null;
      for (const slot of pool) {
        if (slot.entryId === null) continue;
        slot.el.classList.toggle('dimmed', litIds !== null && !litIds.has(slot.entryId));
      }
    },
    beginTransit(): void {},
    beginReturn(_index: number, onDone: () => void): void {
      onDone();
    },
    cancelTransit(): void {},
    returnFromScene(_index: number, nextEntries: ShelfEntry[], onDone: () => void): void {
      entries = nextEntries.slice();
      position = clamp(position, 0, maxIndex());
      derive();
      onDone();
    },
    isBusy(): boolean {
      return false;
    },
    onEntryTap(cb: (id: string) => void): void {
      tapCb = cb;
    },
    onEntryContext(cb: (id: string) => void): void {
      contextCb = cb;
    },
    onSettle(cb: (index: number) => void): void {
      settleCb = cb;
    },
    speak(id: string | null, word = ''): void {
      speakingId = id;
      speakingWord = word;
      for (const slot of pool) {
        if (slot.entryId === null) continue;
        const on = id !== null && slot.entryId === id;
        slot.veilEl.classList.toggle('speaking', on);
        slot.el.classList.toggle('speaking', on);
        if (on) slot.veilWord.textContent = word;
      }
    },
    entryRect(id: string): DOMRect | null {
      const slot = pool.find((s) => s.entryId === id);
      return slot !== undefined ? slot.faceEl.getBoundingClientRect() : null;
    },
    cardsState(): ShelfCardState[] {
      const byId = new Map<string, PoolSlot>();
      for (const slot of pool) {
        if (slot.entryId !== null) byId.set(slot.entryId, slot);
      }
      return entries.map((entry) => {
        const slot = byId.get(entry.id);
        return {
          id: entry.id,
          x: slot !== undefined && Number.isFinite(slot.lastX) ? centerX + slot.lastX : centerX,
          scale: slot !== undefined && Number.isFinite(slot.lastScale) ? slot.lastScale : 0,
          tilt: slot !== undefined && Number.isFinite(slot.lastTilt) ? slot.lastTilt : 0,
          visible: slot !== undefined && !slot.hidden && slot.lastOpacity > 0,
        };
      });
    },
    variant(): PageShelfDials {
      return dials;
    },
    destroy(): void {
      cancelIdlePrewarm();
      window.cancelAnimationFrame(raf);
      root?.remove();
      captionHost?.remove();
      root = null;
      captionHost = null;
      world = null;
      voidEl = null;
      entries = [];
      pool = [];
    },
  };
}
