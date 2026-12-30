import { appBus, consumeFastExit } from '../core/appBus';
import { applyLyricsInk, deriveArtistRoom } from '../core/palette';
import { mediaUrl, player } from '../core/player';
import { playlistsStore } from '../core/playlistsStore';
import { primaryOf } from '../core/searchIndex';
import { fileIntoPlaylist } from '../core/songActions';
import { uiTheme } from '../core/uiTheme';
import { ICON_CURRENT, ICON_FIRST, ICON_SHUFFLE } from './icons';
import { artistRiverSurface } from './artistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import { openNowPlaying } from './overlay';
import { playlistRiverSurface } from './playlistRiverSurface';
import { searchRoomSurface } from './searchRoomSurface';
import { shelfSurface } from './shelfSurface';
import { songsRoomSurface } from './songsRoomSurface';
import type { IndexedTrack } from '../../shared/types';

const CLOSE_MS = 450;
const CLOSE_FAST_MS = 240;
const SWAP_SETTLE_MS = 50;
const WHEEL_GAIN = 2.4;
const WHEEL_MAX = 4200;
const DECAY = 3.6;
const CRAWL_PX_PER_SEC = 10;
const WHEEL_QUIET_MS = 75;
const SETTLE_MIN_MS = 160;
const SETTLE_MAX_MS = 680;
const TAP_GLIDE_MS = 320;
const JUMP_GLIDE_MS = 520;
const HOLD_SPEED_PX_PER_SEC = 460;
const HOLD_WATCHDOG_MS = 220;
const DT_MAX_MS = 50;
const MENU_GRACE_MS = 2000;
const MENU_FADE_MS = 220;
const WINDOW_HALF = 20;
const ROW_H_FALLBACK = 46;
const DRAG_THRESHOLD_PX = 6;
const DRAG_EDGE_RATIO = 0.18;
const DRAG_EDGE_SPEED = 420;

const ICON_DOTS_V = `<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true"><circle cx="12" cy="5.5" r="1.65"/><circle cx="12" cy="12" r="1.65"/><circle cx="12" cy="18.5" r="1.65"/></svg>`;
const ICON_PLAY_SM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" width="20" height="20" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>`;
const ICON_CLEAR = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" width="17" height="17" aria-hidden="true"><path d="M5 7h14M9 7V5.4c0-.8.6-1.4 1.4-1.4h3.2c.8 0 1.4.6 1.4 1.4V7M7.5 7l.8 11.4c.1.9.8 1.6 1.7 1.6h4c.9 0 1.6-.7 1.7-1.6L16.5 7"/></svg>`;
const ICON_QUEUE_LG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" class="qr-card-glyph" aria-hidden="true"><path d="M9.5 6.5h10M9.5 12h10M9.5 17.5h10"/><circle cx="5.2" cy="6.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="5.2" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="5.2" cy="17.5" r="1.2" fill="currentColor" stroke="none"/></svg>`;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

interface TrackAppearance {
  captionLabel: string;
  captionSub: string;
  artUrl: string | null;
  initial: string;
  palette: readonly string[] | null;
  weights: readonly number[] | undefined;
  sig: string;
}

interface RowSlot {
  el: HTMLDivElement;
  titleEl: HTMLSpanElement;
  inlineEl: HTMLDivElement;
  idx: number;
  trackId: string;
}

let roomEl: HTMLDivElement | null = null;
let cardEl: HTMLDivElement | null = null;
let faceEl: HTMLDivElement | null = null;
let captionEl: HTMLDivElement | null = null;
let shuffleBtnEl: HTMLButtonElement | null = null;
let listCountEl: HTMLSpanElement | null = null;
let clearBtnEl: HTMLButtonElement | null = null;
let clearLabelEl: HTMLSpanElement | null = null;
let songViewportEl: HTMLDivElement | null = null;
let songListEl: HTMLDivElement | null = null;
let listNavEl: HTMLDivElement | null = null;
let firstNavBtnEl: HTMLButtonElement | null = null;
let currentNavBtnEl: HTMLButtonElement | null = null;
let emptyMsgEl: HTMLDivElement | null = null;

let opened = false;
let closing = false;
let seatedOver = false;
let hostedRoom: 'artist' | 'songs' | 'playlist' | 'mostPlayed' | null = null;
let handoffActive = false;
let clearArmed = false;
let closeTimer = 0;
let settleRoomTimer = 0;
let revealTimer = 0;
let hostRevealTimer = 0;
let summonCloseTimer = 0;
let visualTimer = 0;
let artSwapGen = 0;
let artCleanTimer = 0;
let captionMainSwapGen = 0;
let captionSubSwapGen = 0;
let captionMainCleanTimer = 0;
let captionSubCleanTimer = 0;
let openFaceGen = 0;

let activeArtUrl: string | null = null;
let activeInitial = '';
let activeEmptyCard = false;
let activeCaption = '';
let activeCaptionSub = '';
let activeVisualSig = '';
let entryShelfTone: { palette: readonly string[] | null; weights: readonly number[] | undefined } = {
  palette: null,
  weights: undefined,
};

let activeRows: RowSlot[] = [];
let spareSlots: RowSlot[] = [];
let windowStart = 0;
let windowEnd = -1;
let rowH = ROW_H_FALLBACK;
let vpHeight = 0;
let listTotalH = 0;
let scrollPos = 0;
let centerIdx = 0;
let hoverIdx: number | null = null;
let hoveredRowEl: HTMLDivElement | null = null;
let pointerArmed = false;
let lastPointerX = -1;
let lastPointerY = -1;
let lastClickKey = '';
let suppressNextDblClick = false;

let velocity = 0;
let lastFlingAt = 0;
let gliding = false;
let glideFrom = 0;
let glideEnd = 0;
let glideDelta = 0;
let glideStart = 0;
let glideDuration = 0;
let glideM = 0;
let heldArrowDir: -1 | 0 | 1 = 0;
let holdFast = false;
let lastHoldRepeatTs = 0;
let animRaf = 0;
let animLastTs = 0;
let listMoving = false;
let ownSelectId: string | null = null;

let menuRowIdx = -1;
let menuRowEl: HTMLDivElement | null = null;
let closingMenuRowEl: HTMLDivElement | null = null;
let menuStep: 'main' | 'playlists' = 'main';
let menuGraceTimer = 0;
let menuCloseTimer = 0;
let menuFlashTimer = 0;
let menuClosing = false;

let dragPending = false;
let dragging = false;
let dragPointerId = -1;
let dragStartX = 0;
let dragStartY = 0;
let dragGrabOffsetY = 0;
let dragRowLeft = 0;
let dragRowWidth = 0;
let dragFromIdx = -1;
let dragDropIdx = -1;
let dragClientY = 0;
let dragGhostEl: HTMLDivElement | null = null;
let dragEdgeRaf = 0;
let dragEdgeLastTs = 0;
let suppressNextClick = false;
let ownReorder = false;

const queueTracks = (): readonly IndexedTrack[] => player.queueTracks;
const railCount = (): number => player.queueTracks.length;
const railMid = (idx: number): number => idx * rowH + rowH / 2;
const minPos = (): number => (railCount() > 0 ? rowH / 2 : 0);
const maxPos = (): number => (railCount() > 0 ? (railCount() - 1) * rowH + rowH / 2 : 0);

const nearestIndexForPos = (pos: number): number => {
  const n = railCount();
  if (n <= 1 || rowH <= 0) return 0;
  return clamp(Math.round(pos / rowH - 0.5), 0, n - 1);
};

const clearRoomSettled = (): void => {
  if (settleRoomTimer !== 0) {
    window.clearTimeout(settleRoomTimer);
    settleRoomTimer = 0;
  }
  if (
    !document.body.classList.contains('artist-room-open') &&
    !document.body.classList.contains('songs-room-open') &&
    !document.body.classList.contains('playlist-room-open') &&
    !document.body.classList.contains('most-played-room-open') &&
    !document.body.classList.contains('search-room-open') &&
    !document.body.classList.contains('queue-room-open') &&
    !document.body.classList.contains('settings-open') &&
    !document.body.classList.contains('overlay-open')
  ) {
    document.body.classList.remove('room-settled');
  }
};

const appearanceForTrack = (track: IndexedTrack | undefined): TrackAppearance => {
  if (track === undefined) {
    const palette = entryShelfTone.palette;
    return {
      captionLabel: '',
      captionSub: '',
      artUrl: null,
      initial: '',
      palette,
      weights: entryShelfTone.weights,
      sig: `empty\u0001${palette?.join(',') ?? ''}`,
    };
  }
  const captionLabel = track.album !== null && track.album.trim() !== '' ? track.album.trim() : 'Single';
  const captionSub = primaryOf(track)?.trim() ?? '';
  const artUrl = track.artFile !== null ? mediaUrl(track.artFile) : null;
  const initial = track.title.trim().charAt(0).toUpperCase() || '?';
  const palette = track.palette ?? null;
  const weights = track.paletteWeights;
  return {
    captionLabel,
    captionSub,
    artUrl,
    initial,
    palette,
    weights,
    sig: `${artUrl ?? ''}\u0001${artUrl === null ? initial : ''}\u0001${captionLabel}\u0001${captionSub}\u0001${palette?.join(',') ?? ''}`,
  };
};

const setListMoving = (next: boolean): void => {
  if (listMoving === next) return;
  listMoving = next;
  songListEl?.classList.toggle('moving', next);
};

const clearVisualSettle = (): void => {
  if (visualTimer !== 0) {
    window.clearTimeout(visualTimer);
    visualTimer = 0;
  }
};

const stopMotion = (): void => {
  if (animRaf !== 0) {
    cancelAnimationFrame(animRaf);
    animRaf = 0;
  }
  animLastTs = 0;
  velocity = 0;
  gliding = false;
  heldArrowDir = 0;
  holdFast = false;
  lastHoldRepeatTs = 0;
  setListMoving(false);
};

const clearMenuTimers = (): void => {
  if (menuGraceTimer !== 0) {
    window.clearTimeout(menuGraceTimer);
    menuGraceTimer = 0;
  }
  if (menuCloseTimer !== 0) {
    window.clearTimeout(menuCloseTimer);
    menuCloseTimer = 0;
  }
  if (menuFlashTimer !== 0) {
    window.clearTimeout(menuFlashTimer);
    menuFlashTimer = 0;
  }
  if (menuStepTimer !== 0) {
    window.clearTimeout(menuStepTimer);
    menuStepTimer = 0;
  }
};

const finishCloseMenu = (el: HTMLDivElement | null): void => {
  clearMenuTimers();
  if (el !== null) {
    el.classList.remove('menu-open');
    const inline = el.querySelector<HTMLDivElement>('.ar-row-inline');
    if (inline !== null) {
      inline.classList.remove('shown', 'step-swap');
      inline.replaceChildren();
    }
  }
  menuRowIdx = -1;
  menuRowEl = null;
  menuStep = 'main';
  menuClosing = false;
};

const closeInlineMenu = (instant = false): void => {
  if (menuRowIdx < 0 && menuRowEl === null) return;
  const target = menuRowEl;
  const noMotion = document.documentElement.classList.contains('no-motion');
  if (instant || noMotion || target === null) {
    finishCloseMenu(target);
    return;
  }
  if (menuClosing) return;
  clearMenuTimers();
  menuClosing = true;
  const inline = target.querySelector<HTMLDivElement>('.ar-row-inline');
  if (inline !== null) inline.classList.remove('shown');
  menuCloseTimer = window.setTimeout(() => {
    menuCloseTimer = 0;
    finishCloseMenu(target);
  }, MENU_FADE_MS);
};

const cancelMenuGrace = (): void => {
  if (menuGraceTimer !== 0) {
    window.clearTimeout(menuGraceTimer);
    menuGraceTimer = 0;
  }
  if (menuClosing && menuRowEl !== null) {
    if (menuCloseTimer !== 0) {
      window.clearTimeout(menuCloseTimer);
      menuCloseTimer = 0;
    }
    menuClosing = false;
    const inline = menuRowEl.querySelector<HTMLDivElement>('.ar-row-inline');
    if (inline !== null) inline.classList.add('shown');
  }
};

const startMenuGrace = (): void => {
  if (menuRowIdx < 0 || menuClosing) return;
  if (menuGraceTimer !== 0) window.clearTimeout(menuGraceTimer);
  menuGraceTimer = window.setTimeout(() => {
    menuGraceTimer = 0;
    closeInlineMenu(false);
  }, MENU_GRACE_MS);
};

const syncClearButton = (): void => {
  if (clearBtnEl === null || clearLabelEl === null) return;
  const len = railCount();
  const canClear = len > 0 && (player.queuePosition >= 0 ? len > 1 : true);
  clearBtnEl.disabled = !canClear;
  if (!canClear) clearArmed = false;
  clearBtnEl.classList.toggle('armed', clearArmed);
  clearLabelEl.textContent = clearArmed ? 'Confirm?' : 'Clear';
};

const disarmClear = (): void => {
  if (!clearArmed) return;
  clearArmed = false;
  syncClearButton();
};

const syncShuffleButton = (): void => {
  if (shuffleBtnEl === null) return;
  const upcoming = Math.max(0, railCount() - Math.max(0, player.queuePosition + 1));
  shuffleBtnEl.disabled = upcoming < 2;
};

const syncListNav = (): void => {
  if (listNavEl === null || firstNavBtnEl === null || currentNavBtnEl === null) return;
  const total = railCount();
  if (total <= 1) {
    listNavEl.hidden = true;
    return;
  }
  listNavEl.hidden = false;
  const effectiveIdx = gliding ? nearestIndexForPos(glideEnd) : centerIdx;
  firstNavBtnEl.disabled = effectiveIdx === 0;
  const playPos = player.queuePosition;
  const hasCurrent = playPos >= 0 && playPos < total;
  currentNavBtnEl.disabled = !hasCurrent || effectiveIdx === playPos;
};

const jumpToIndex = (targetIdx: number): void => {
  if (!opened || closing || dragging) return;
  const total = railCount();
  if (total === 0) return;
  const idx = clamp(targetIdx, 0, total - 1);
  disarmClear();
  closeInlineMenu();
  hoverIdx = null;
  pointerArmed = false;
  lastPointerX = -1;
  lastPointerY = -1;
  syncHoveredRow();
  const carry = gliding ? currentGlideVelocity() : velocity;
  heldArrowDir = 0;
  holdFast = false;
  const travel = Math.abs(railMid(idx) - scrollPos);
  const dur = clamp(240 + travel * 0.45, TAP_GLIDE_MS, JUMP_GLIDE_MS);
  startCurveToIndex(idx, dur, carry);
  centerIdx = idx;
  syncCenteredRow();
  syncListCount();
  scheduleDisplayVisuals(true, true);
};

const syncListCount = (): void => {
  syncListNav();
  if (listCountEl === null) return;
  const total = railCount();
  if (total === 0) {
    listCountEl.textContent = '0 / 0';
    listCountEl.style.width = 'calc(5ch + 5 * 0.14em)';
    return;
  }
  const active = hoverIdx !== null ? hoverIdx : centerIdx;
  const cur = clamp(active, 0, total - 1) + 1;
  const digits = String(total).length;
  const chars = digits * 2 + 3;
  listCountEl.style.width = `calc(${chars}ch + ${chars} * 0.14em)`;
  listCountEl.textContent = `${cur} / ${total}`;
};

const makeFaceLayer = (
  artUrl: string | null,
  initial: string,
  emptyCard: boolean,
  syncDecode = false,
): { layer: HTMLDivElement; img: HTMLImageElement | null } => {
  const layer = document.createElement('div');
  layer.className = emptyCard ? 'ar-face-layer ar-face-tinted' : 'ar-face-layer';
  let img: HTMLImageElement | null = null;
  if (emptyCard) {
    layer.innerHTML = ICON_QUEUE_LG;
  } else if (artUrl !== null) {
    img = document.createElement('img');
    img.src = artUrl;
    img.alt = '';
    img.decoding = syncDecode ? 'sync' : 'async';
    layer.append(img);
  } else {
    const init = document.createElement('span');
    init.className = 'artist-room-card-initial';
    init.textContent = initial;
    layer.append(init);
  }
  return { layer, img };
};

const updateFaceVisual = (
  artUrl: string | null,
  initial: string,
  animate: boolean,
  emptyCard: boolean,
  syncDecode = false,
): void => {
  if (faceEl === null) return;
  const noMotion = document.documentElement.classList.contains('no-motion');
  const existing = Array.from(faceEl.querySelectorAll<HTMLDivElement>('.ar-face-layer'));
  if (!animate || noMotion || existing.length === 0) {
    window.clearTimeout(artCleanTimer);
    artCleanTimer = 0;
    ++artSwapGen;
    const { layer } = makeFaceLayer(artUrl, initial, emptyCard, syncDecode);
    layer.classList.add('active', 'instant');
    faceEl.replaceChildren(layer);
    return;
  }
  const myGen = ++artSwapGen;
  const { layer, img } = makeFaceLayer(artUrl, initial, emptyCard, false);
  faceEl.append(layer);

  const reveal = (): void => {
    if (myGen !== artSwapGen || faceEl === null) {
      layer.remove();
      return;
    }
    requestAnimationFrame(() => {
      if (myGen !== artSwapGen || faceEl === null) {
        layer.remove();
        return;
      }
      requestAnimationFrame(() => {
        if (myGen !== artSwapGen || faceEl === null) {
          layer.remove();
          return;
        }
        layer.classList.add('active');
        window.clearTimeout(artCleanTimer);
        artCleanTimer = window.setTimeout(() => {
          artCleanTimer = 0;
          if (faceEl === null) return;
          const layers = Array.from(faceEl.querySelectorAll<HTMLDivElement>('.ar-face-layer'));
          let topmost = -1;
          for (let i = layers.length - 1; i >= 0; i -= 1) {
            if (layers[i]?.classList.contains('active')) {
              topmost = i;
              break;
            }
          }
          for (let i = 0; i < topmost; i += 1) layers[i]?.remove();
        }, 340);
      });
    });
  };

  if (img !== null && typeof img.decode === 'function') {
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      reveal();
    };
    const fallback = window.setTimeout(finish, 120);
    void img.decode().then(
      () => {
        window.clearTimeout(fallback);
        finish();
      },
      () => {
        window.clearTimeout(fallback);
        finish();
      },
    );
  } else {
    reveal();
  }
};

const clearCaptionTimers = (): void => {
  window.clearTimeout(captionMainCleanTimer);
  captionMainCleanTimer = 0;
  window.clearTimeout(captionSubCleanTimer);
  captionSubCleanTimer = 0;
  ++captionMainSwapGen;
  ++captionSubSwapGen;
};

const swapCaptionSlot = (slot: 'main' | 'sub', text: string): void => {
  if (captionEl === null) return;
  const slotCls = slot === 'main' ? 'ar-caption-main' : 'ar-caption-sub';
  const existing = Array.from(captionEl.querySelectorAll<HTMLDivElement>(`.ar-caption-line.${slotCls}`));
  const myGen = slot === 'main' ? ++captionMainSwapGen : ++captionSubSwapGen;
  for (const old of existing) {
    old.classList.remove('active', 'instant');
    old.classList.add('leaving');
  }
  const scheduleClean = (): void => {
    const clean = (): void => {
      if (slot === 'main') captionMainCleanTimer = 0;
      else captionSubCleanTimer = 0;
      if (captionEl === null) return;
      for (const old of Array.from(captionEl.querySelectorAll<HTMLDivElement>(`.ar-caption-line.${slotCls}.leaving`))) {
        old.remove();
      }
    };
    if (slot === 'main') {
      window.clearTimeout(captionMainCleanTimer);
      captionMainCleanTimer = window.setTimeout(clean, 260);
    } else {
      window.clearTimeout(captionSubCleanTimer);
      captionSubCleanTimer = window.setTimeout(clean, 260);
    }
  };
  if (text === '') {
    scheduleClean();
    return;
  }
  const next = document.createElement('div');
  next.className = `ar-caption-line ${slotCls}`;
  next.textContent = text;
  captionEl.append(next);
  requestAnimationFrame(() => {
    if (myGen !== (slot === 'main' ? captionMainSwapGen : captionSubSwapGen)) return;
    requestAnimationFrame(() => {
      if (myGen !== (slot === 'main' ? captionMainSwapGen : captionSubSwapGen)) return;
      next.classList.add('active');
      scheduleClean();
    });
  });
};

const updateCaptionVisual = (label: string, sub: string, animate: boolean): void => {
  if (captionEl === null) return;
  const mainChanged = label !== activeCaption;
  const subChanged = sub !== activeCaptionSub;
  if (!mainChanged && !subChanged && captionEl.childElementCount > 0) return;
  activeCaption = label;
  activeCaptionSub = sub;
  const noMotion = document.documentElement.classList.contains('no-motion');
  const hasAny = captionEl.childElementCount > 0;
  if (!animate || noMotion || !hasAny) {
    clearCaptionTimers();
    captionEl.replaceChildren();
    if (label !== '') {
      const main = document.createElement('div');
      main.className = 'ar-caption-line ar-caption-main active instant';
      main.textContent = label;
      captionEl.append(main);
    }
    if (sub !== '') {
      const subEl = document.createElement('div');
      subEl.className = 'ar-caption-line ar-caption-sub active instant';
      subEl.textContent = sub;
      captionEl.append(subEl);
    }
    return;
  }
  if (mainChanged) swapCaptionSlot('main', label);
  if (subChanged) swapCaptionSlot('sub', sub);
};

const queueFaceCrossfade = (artUrl: string | null, initial: string, emptyCard: boolean): void => {
  const gen = ++openFaceGen;
  requestAnimationFrame(() => {
    if (!opened || closing || gen !== openFaceGen) return;
    updateFaceVisual(artUrl, initial, true, emptyCard);
  });
};

const renderVisuals = (
  app: TrackAppearance,
  opts: { pushTheme: boolean; animate: boolean; force?: boolean; deferFace?: boolean; syncDecode?: boolean; emptyCard?: boolean },
): void => {
  if (roomEl === null) return;
  const isEmptyCard = opts.emptyCard === true;
  const fullSig = `${isEmptyCard ? 'E' : 'T'}\u0001${app.sig}`;
  if (opts.force !== true && fullSig === activeVisualSig) return;
  const artChanged =
    opts.force === true ||
    isEmptyCard !== activeEmptyCard ||
    app.artUrl !== activeArtUrl ||
    app.initial !== activeInitial;
  activeVisualSig = fullSig;
  activeArtUrl = isEmptyCard ? null : app.artUrl;
  activeInitial = isEmptyCard ? '' : app.initial;
  activeEmptyCard = isEmptyCard;

  const colors = deriveArtistRoom(app.palette, app.weights);
  roomEl.style.setProperty('--room-stage', colors.stage);
  roomEl.style.setProperty('--room-ring', colors.ring);
  roomEl.style.setProperty('--room-glow', colors.glow);
  roomEl.style.setProperty('--room-ledger', colors.ledger);
  roomEl.style.setProperty('--room-spine-muted', colors.spineMuted);
  roomEl.style.setProperty('--room-card', colors.cardFace);
  roomEl.style.setProperty('--room-card-ink', colors.cardInk);
  applyLyricsInk(roomEl, app.palette, app.weights);

  if (opts.pushTheme && opened && !closing) {
    if (app.palette !== null) uiTheme.pushSelection(app.palette, app.weights);
    else uiTheme.popSelection();
  }
  if (artChanged) {
    if (opts.deferFace === true) {
      queueFaceCrossfade(activeArtUrl, activeInitial, isEmptyCard);
    } else {
      ++openFaceGen;
      updateFaceVisual(activeArtUrl, activeInitial, opts.animate, isEmptyCard, opts.syncDecode === true);
    }
  }
  updateCaptionVisual(isEmptyCard ? '' : app.captionLabel, isEmptyCard ? '' : app.captionSub, opts.animate);
};

const currentDisplayTrack = (): IndexedTrack | undefined => {
  const list = queueTracks();
  if (list.length === 0) return undefined;
  const idx = hoverIdx !== null ? hoverIdx : centerIdx;
  return list[clamp(idx, 0, list.length - 1)];
};

const scheduleDisplayVisuals = (immediate: boolean, animate = true): void => {
  clearVisualSettle();
  const apply = (): void => {
    if (!opened || closing) return;
    const isEmpty = railCount() === 0;
    const app = appearanceForTrack(currentDisplayTrack());
    renderVisuals(app, { pushTheme: true, animate, emptyCard: isEmpty });
  };
  if (immediate) {
    apply();
    return;
  }
  visualTimer = window.setTimeout(() => {
    visualTimer = 0;
    apply();
  }, SWAP_SETTLE_MS);
};

const createRowSlot = (): RowSlot => {
  const row = document.createElement('div');
  row.className = 'artist-song-row';
  row.setAttribute('role', 'button');

  const playGlyph = document.createElement('span');
  playGlyph.className = 'ar-row-play';
  playGlyph.setAttribute('aria-hidden', 'true');
  playGlyph.innerHTML = ICON_PLAY_SM;

  const main = document.createElement('div');
  main.className = 'ar-row-main';

  const title = document.createElement('span');
  title.className = 'ar-row-title';

  const inline = document.createElement('div');
  inline.className = 'ar-row-inline';

  main.append(title, inline);

  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'ar-row-more';
  more.setAttribute('aria-label', 'Song options');
  more.innerHTML = ICON_DOTS_V;

  row.append(playGlyph, main, more);
  return { el: row, titleEl: title, inlineEl: inline, idx: -1, trackId: '' };
};

const bindSlot = (slot: RowSlot, track: IndexedTrack, idx: number, playPos: number): void => {
  slot.idx = idx;
  slot.trackId = track.id;
  slot.el.dataset.id = track.id;
  slot.el.dataset.index = String(idx);
  slot.el.classList.toggle('playing', idx === playPos);
  slot.el.classList.toggle('qr-row-played', playPos >= 0 && idx < playPos);
  slot.el.classList.toggle('centered', idx === centerIdx);
  if (slot.titleEl.textContent !== track.title) {
    slot.titleEl.textContent = track.title;
  }
  if (dragging) applyDragShiftToSlot(slot);
  else {
    slot.el.classList.remove('qr-dragging', 'qr-shift');
    slot.el.style.transform = '';
  }
};

const slotForIndex = (idx: number): RowSlot | null => {
  if (idx < windowStart || idx > windowEnd) return null;
  return activeRows[idx - windowStart] ?? null;
};

const resizeActiveRows = (count: number): void => {
  if (songListEl === null) return;
  if (activeRows.length > count) {
    const excess = activeRows.splice(count);
    for (const slot of excess) {
      slot.el.classList.remove('centered', 'hovered', 'playing', 'qr-row-played', 'menu-open', 'qr-dragging', 'qr-shift');
      slot.el.style.transform = '';
      slot.el.remove();
      spareSlots.push(slot);
    }
    return;
  }
  if (activeRows.length < count) {
    const frag = document.createDocumentFragment();
    while (activeRows.length < count) {
      const slot = spareSlots.pop() ?? createRowSlot();
      activeRows.push(slot);
      frag.append(slot.el);
    }
    songListEl.append(frag);
  }
};

const syncCenteredRow = (): void => {
  for (let i = 0; i < activeRows.length; i += 1) {
    const slot = activeRows[i]!;
    slot.el.classList.toggle('centered', slot.idx === centerIdx);
  }
};

const syncHoveredRow = (): void => {
  const nextEl = hoverIdx !== null ? (slotForIndex(hoverIdx)?.el ?? null) : null;
  if (hoveredRowEl !== null && hoveredRowEl !== nextEl) {
    hoveredRowEl.classList.remove('hovered');
  }
  if (nextEl !== null) nextEl.classList.add('hovered');
  hoveredRowEl = nextEl;
  songListEl?.classList.toggle('hovering', nextEl !== null);
};

const applyDragShiftToSlot = (slot: RowSlot): void => {
  if (!dragging) return;
  if (slot.idx === dragFromIdx) {
    slot.el.classList.add('qr-dragging');
    slot.el.classList.remove('qr-shift');
    slot.el.style.transform = '';
    return;
  }
  slot.el.classList.remove('qr-dragging');
  slot.el.classList.add('qr-shift');
  if (dragDropIdx > dragFromIdx && slot.idx > dragFromIdx && slot.idx <= dragDropIdx) {
    slot.el.style.transform = `translate3d(0, ${-rowH}px, 0)`;
  } else if (dragDropIdx < dragFromIdx && slot.idx >= dragDropIdx && slot.idx < dragFromIdx) {
    slot.el.style.transform = `translate3d(0, ${rowH}px, 0)`;
  } else {
    slot.el.style.transform = '';
  }
};

const updateAllDragShifts = (): void => {
  for (const slot of activeRows) applyDragShiftToSlot(slot);
};

const ensureWindow = (): void => {
  if (songListEl === null) return;
  const total = railCount();
  if (total === 0) {
    resizeActiveRows(0);
    windowStart = 0;
    windowEnd = -1;
    hoveredRowEl = null;
    songListEl.classList.remove('hovering');
    return;
  }
  const anchor = nearestIndexForPos(scrollPos);
  const maxStart = Math.max(0, total - 1 - WINDOW_HALF * 2);
  const desiredStart = clamp(anchor - WINDOW_HALF, 0, maxStart);
  const desiredEnd = Math.min(total - 1, desiredStart + WINDOW_HALF * 2);
  if (desiredStart === windowStart && desiredEnd === windowEnd && activeRows.length === desiredEnd - desiredStart + 1) {
    return;
  }
  const list = queueTracks();
  const playPos = player.queuePosition;
  const count = desiredEnd - desiredStart + 1;

  if (activeRows.length !== count || desiredStart > windowEnd || desiredEnd < windowStart) {
    resizeActiveRows(count);
    for (let k = 0; k < count; k += 1) {
      const idx = desiredStart + k;
      const track = list[idx];
      const slot = activeRows[k];
      if (track === undefined || slot === undefined) break;
      bindSlot(slot, track, idx, playPos);
    }
    windowStart = desiredStart;
    windowEnd = desiredEnd;
    syncCenteredRow();
    if (hoverIdx !== null || hoveredRowEl !== null) syncHoveredRow();
    return;
  }

  if (desiredStart > windowStart) {
    const shift = desiredStart - windowStart;
    const moved = activeRows.splice(0, shift);
    const frag = document.createDocumentFragment();
    for (let k = 0; k < moved.length; k += 1) {
      const slot = moved[k];
      const idx = windowEnd + 1 + k;
      const track = list[idx];
      if (slot === undefined || track === undefined) break;
      slot.el.classList.remove('centered', 'hovered');
      bindSlot(slot, track, idx, playPos);
      frag.append(slot.el);
    }
    activeRows.push(...moved);
    songListEl.append(frag);
  } else if (desiredStart < windowStart) {
    const shift = windowStart - desiredStart;
    const moved = activeRows.splice(activeRows.length - shift, shift);
    const frag = document.createDocumentFragment();
    for (let k = 0; k < moved.length; k += 1) {
      const slot = moved[k];
      const idx = desiredStart + k;
      const track = list[idx];
      if (slot === undefined || track === undefined) break;
      slot.el.classList.remove('centered', 'hovered');
      bindSlot(slot, track, idx, playPos);
      frag.append(slot.el);
    }
    activeRows.unshift(...moved);
    songListEl.prepend(frag);
  }

  windowStart = desiredStart;
  windowEnd = desiredEnd;
  syncCenteredRow();
  if (hoverIdx !== null || hoveredRowEl !== null) syncHoveredRow();
};

const applyListTransform = (): void => {
  if (songListEl === null || songViewportEl === null) return;
  if (railCount() === 0 || vpHeight <= 0) {
    songListEl.style.transform = '';
    songViewportEl.classList.remove('fade-top', 'fade-bottom');
    return;
  }
  ensureWindow();
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const railY = vpHeight / 2 - scrollPos;
  const y = Math.round((railY + windowStart * rowH) * dpr) / dpr;
  songListEl.style.transform = `translate3d(0, ${y}px, 0)`;
  songViewportEl.classList.toggle('fade-top', railY < -2);
  songViewportEl.classList.toggle('fade-bottom', railY + listTotalH > vpHeight + 2);
};

const measureGeometry = (): void => {
  if (songViewportEl === null) return;
  vpHeight = songViewportEl.clientHeight;
  const first = activeRows[0]?.el;
  if (first !== undefined) {
    const h = first.getBoundingClientRect().height;
    if (h > 10) rowH = h;
  }
  listTotalH = railCount() * rowH;
};

const syncEmptyState = (): void => {
  const isEmpty = railCount() === 0;
  songViewportEl?.classList.toggle('empty-center', isEmpty);
  if (emptyMsgEl !== null) emptyMsgEl.hidden = !isEmpty;
  if (songListEl !== null) songListEl.hidden = isEmpty;
};

const rebuildWindowAt = (targetIdx: number): void => {
  closeInlineMenu(true);
  hoverIdx = null;
  syncHoveredRow();
  syncEmptyState();
  const total = railCount();
  if (total === 0) {
    resizeActiveRows(0);
    windowStart = 0;
    windowEnd = -1;
    centerIdx = 0;
    scrollPos = 0;
    listTotalH = 0;
    applyListTransform();
    syncListCount();
    syncClearButton();
    syncShuffleButton();
    return;
  }
  centerIdx = clamp(targetIdx, 0, total - 1);
  windowStart = 0;
  windowEnd = -1;
  scrollPos = railMid(centerIdx);
  ensureWindow();
  measureGeometry();
  scrollPos = railMid(centerIdx);
  applyListTransform();
  syncCenteredRow();
  syncListCount();
  syncClearButton();
  syncShuffleButton();
};

const refreshSlotsInPlace = (): void => {
  const total = railCount();
  syncEmptyState();
  if (total === 0) {
    rebuildWindowAt(0);
    return;
  }
  listTotalH = total * rowH;
  centerIdx = clamp(centerIdx, 0, total - 1);
  scrollPos = clamp(scrollPos, minPos(), maxPos());
  const list = queueTracks();
  const playPos = player.queuePosition;
  const anchor = nearestIndexForPos(scrollPos);
  const desiredStart = Math.max(0, anchor - WINDOW_HALF);
  const desiredEnd = Math.min(total - 1, anchor + WINDOW_HALF);
  const count = desiredEnd - desiredStart + 1;
  resizeActiveRows(count);
  for (let k = 0; k < count; k += 1) {
    const idx = desiredStart + k;
    const track = list[idx];
    const slot = activeRows[k];
    if (track === undefined || slot === undefined) break;
    bindSlot(slot, track, idx, playPos);
  }
  windowStart = desiredStart;
  windowEnd = desiredEnd;
  applyListTransform();
  syncCenteredRow();
  syncHoveredRow();
  syncListCount();
  syncClearButton();
  syncShuffleButton();
};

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

const currentGlideVelocity = (): number => {
  if (!gliding || glideDuration <= 0) return 0;
  const s = clamp((performance.now() - glideStart) / glideDuration, 0, 1);
  return (glideDelta * glideSlope(s) * 1000) / glideDuration;
};

const syncCenterFromPos = (): void => {
  if (railCount() === 0) return;
  const next = nearestIndexForPos(scrollPos);
  if (next !== centerIdx) {
    centerIdx = next;
    syncCenteredRow();
    syncListCount();
  }
};

const startCurveToIndex = (targetIdx: number, durationMs: number, startSpeedPx = 0): void => {
  if (railCount() === 0) return;
  const idx = clamp(targetIdx, 0, railCount() - 1);
  const targetPos = railMid(idx);
  const noMotion = document.documentElement.classList.contains('no-motion');
  const delta = targetPos - scrollPos;
  if (noMotion || Math.abs(delta) < 0.35) {
    gliding = false;
    velocity = 0;
    scrollPos = targetPos;
    centerIdx = idx;
    applyListTransform();
    syncCenteredRow();
    syncListCount();
    return;
  }
  const dur = Math.max(120, durationMs);
  glideFrom = scrollPos;
  glideEnd = targetPos;
  glideDelta = delta;
  glideDuration = dur;
  glideStart = performance.now();
  const sameDir = startSpeedPx !== 0 && Math.sign(startSpeedPx) === Math.sign(delta);
  glideM = sameDir ? clamp((startSpeedPx * (dur / 1000)) / delta, 0, 4.5) : 0;
  velocity = 0;
  gliding = true;
  wakeAnim();
};

const settleFling = (frameMs: number): void => {
  if (railCount() === 0) {
    velocity = 0;
    return;
  }
  const heading = Math.abs(velocity) < CRAWL_PX_PER_SEC ? 0 : Math.sign(velocity);
  const projected = clamp(scrollPos + velocity / DECAY, minPos(), maxPos());
  let targetIdx = nearestIndexForPos(projected);
  const targetMid = railMid(targetIdx);
  if (heading > 0 && targetMid < scrollPos - 0.5 && targetIdx < railCount() - 1) {
    targetIdx += 1;
  } else if (heading < 0 && targetMid > scrollPos + 0.5 && targetIdx > 0) {
    targetIdx -= 1;
  }
  const targetPos = railMid(targetIdx);
  const travel = Math.abs(targetPos - scrollPos);
  const speed = velocity;
  const dur =
    heading === 0 || Math.abs(speed) < CRAWL_PX_PER_SEC
      ? clamp(travel * 5, SETTLE_MIN_MS, SETTLE_MAX_MS)
      : clamp(((2 * travel) / Math.abs(speed)) * 1000, SETTLE_MIN_MS, SETTLE_MAX_MS);
  velocity = 0;
  startCurveToIndex(targetIdx, dur, speed);
  if (!gliding) return;
  glideStart = performance.now() - frameMs;
  const s = clamp(frameMs / glideDuration, 0, 1);
  scrollPos = glideFrom + glideDelta * glideCurve(s);
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  if (Math.abs(glideEnd - scrollPos) * dpr < 0.5) {
    scrollPos = glideEnd;
    gliding = false;
  }
};

const releaseArrow = (): void => {
  if (heldArrowDir === 0 && !holdFast) return;
  const dir = heldArrowDir;
  const wasFast = holdFast;
  heldArrowDir = 0;
  holdFast = false;
  lastHoldRepeatTs = 0;
  if (!opened || closing || railCount() === 0) return;
  if (wasFast && dir !== 0) {
    velocity = dir * HOLD_SPEED_PX_PER_SEC;
    settleFling(0);
    applyListTransform();
    if (!gliding) {
      setListMoving(false);
      scheduleDisplayVisuals(true, true);
    }
  }
};

const stepAnimFrame = (ts: number): void => {
  animRaf = 0;
  if (!opened || closing || railCount() === 0 || dragging) {
    stopMotion();
    return;
  }
  const fresh = animLastTs === 0;
  const dtMs = fresh ? 16 : Math.min(DT_MAX_MS, Math.max(1, ts - animLastTs));
  animLastTs = ts;
  const dt = dtMs / 1000;
  const dpr = Math.max(1, window.devicePixelRatio || 1);

  if (holdFast && heldArrowDir !== 0) {
    if (lastHoldRepeatTs > 0 && performance.now() - lastHoldRepeatTs > HOLD_WATCHDOG_MS) {
      releaseArrow();
      return;
    }
    const lo = minPos();
    const hi = maxPos();
    const nextPos = clamp(scrollPos + heldArrowDir * HOLD_SPEED_PX_PER_SEC * dt, lo, hi);
    scrollPos = nextPos;
    const hitEnd = (heldArrowDir < 0 && scrollPos <= lo + 0.4) || (heldArrowDir > 0 && scrollPos >= hi - 0.4);
    if (hitEnd) {
      const endIdx = heldArrowDir < 0 ? 0 : railCount() - 1;
      scrollPos = railMid(endIdx);
      holdFast = false;
      centerIdx = endIdx;
      syncCenteredRow();
      syncListCount();
      setListMoving(false);
      scheduleDisplayVisuals(true, true);
    } else {
      syncCenterFromPos();
    }
    applyListTransform();
    if (holdFast) animRaf = requestAnimationFrame(stepAnimFrame);
    else animLastTs = 0;
    return;
  }

  if (gliding) {
    const s = clamp((performance.now() - glideStart) / glideDuration, 0, 1);
    scrollPos = glideFrom + glideDelta * glideCurve(s);
    syncCenterFromPos();
    if (s >= 1 || Math.abs(glideEnd - scrollPos) * dpr < 0.5) {
      scrollPos = glideEnd;
      gliding = false;
      velocity = 0;
      centerIdx = nearestIndexForPos(scrollPos);
      syncCenteredRow();
      syncListCount();
      setListMoving(false);
      scheduleDisplayVisuals(true, true);
    }
    applyListTransform();
    if (gliding) animRaf = requestAnimationFrame(stepAnimFrame);
    else animLastTs = 0;
    return;
  }

  if (velocity !== 0) {
    const now = performance.now();
    if (now - lastFlingAt > WHEEL_QUIET_MS) {
      settleFling(dtMs);
    } else {
      const d = fresh ? clamp((now - lastFlingAt) / 1000, 0, DT_MAX_MS / 1000) : dt;
      velocity *= Math.exp(-DECAY * d);
      const lo = minPos();
      const hi = maxPos();
      const nextPos = clamp(scrollPos + velocity * d, lo, hi);
      if (nextPos !== scrollPos + velocity * d) {
        scrollPos = nextPos;
        velocity = 0;
      } else {
        scrollPos = nextPos;
      }
    }
    syncCenterFromPos();
    applyListTransform();
    if (velocity !== 0 || gliding) {
      animRaf = requestAnimationFrame(stepAnimFrame);
    } else {
      setListMoving(false);
      scheduleDisplayVisuals(true, true);
      animLastTs = 0;
    }
    return;
  }

  setListMoving(false);
  animLastTs = 0;
};

const wakeAnim = (): void => {
  if (!opened || closing || animRaf !== 0) return;
  setListMoving(true);
  animLastTs = 0;
  animRaf = requestAnimationFrame(stepAnimFrame);
};

const stopDragEdgeLoop = (): void => {
  if (dragEdgeRaf !== 0) {
    cancelAnimationFrame(dragEdgeRaf);
    dragEdgeRaf = 0;
  }
  dragEdgeLastTs = 0;
};

const computeDropIndex = (clientY: number, vpRect?: DOMRect): number => {
  if (songViewportEl === null || railCount() === 0 || rowH <= 0) return 0;
  const rect = vpRect ?? songViewportEl.getBoundingClientRect();
  const vpCenterY = rect.top + rect.height / 2;
  const railPosAtCursor = scrollPos + (clientY - vpCenterY);
  return clamp(Math.round(railPosAtCursor / rowH - 0.5), 0, railCount() - 1);
};

const positionDragGhost = (clientY: number): void => {
  if (dragGhostEl === null) return;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const y = Math.round((clientY - dragGrabOffsetY) * dpr) / dpr;
  const x = Math.round(dragRowLeft * dpr) / dpr;
  dragGhostEl.style.transform = `translate3d(${x}px, ${y}px, 0)`;
};

const stepDragEdge = (ts: number): void => {
  dragEdgeRaf = 0;
  if (!dragging || songViewportEl === null || !opened || closing) {
    dragEdgeLastTs = 0;
    return;
  }
  const rect = songViewportEl.getBoundingClientRect();
  const zone = Math.max(32, rect.height * DRAG_EDGE_RATIO);
  let dir = 0;
  let strength = 0;
  if (dragClientY < rect.top + zone) {
    dir = -1;
    strength = clamp((rect.top + zone - dragClientY) / zone, 0, 1);
  } else if (dragClientY > rect.bottom - zone) {
    dir = 1;
    strength = clamp((dragClientY - (rect.bottom - zone)) / zone, 0, 1);
  }
  if (dir === 0) {
    dragEdgeLastTs = 0;
    return;
  }
  const dtMs = dragEdgeLastTs === 0 ? 16 : Math.min(DT_MAX_MS, Math.max(1, ts - dragEdgeLastTs));
  dragEdgeLastTs = ts;
  const next = clamp(scrollPos + dir * DRAG_EDGE_SPEED * strength * (dtMs / 1000), minPos(), maxPos());
  if (next !== scrollPos) {
    scrollPos = next;
    applyListTransform();
    const nextDrop = computeDropIndex(dragClientY, rect);
    if (nextDrop !== dragDropIdx) {
      dragDropIdx = nextDrop;
      updateAllDragShifts();
    }
  }
  dragEdgeRaf = requestAnimationFrame(stepDragEdge);
};

const cleanupDrag = (): void => {
  stopDragEdgeLoop();
  dragPending = false;
  dragging = false;
  dragPointerId = -1;
  dragFromIdx = -1;
  dragDropIdx = -1;
  dragGhostEl?.remove();
  dragGhostEl = null;
  songListEl?.classList.remove('qr-dragging-list');
  for (const slot of activeRows) {
    slot.el.classList.remove('qr-dragging', 'qr-shift');
    slot.el.style.transform = '';
  }
};

const cancelDrag = (): boolean => {
  if (!dragging && !dragPending) return false;
  const wasDragging = dragging;
  cleanupDrag();
  if (wasDragging) {
    syncCenteredRow();
    syncListCount();
  }
  return wasDragging;
};

const beginDrag = (clientY: number): void => {
  const slot = slotForIndex(dragFromIdx);
  const track = queueTracks()[dragFromIdx];
  if (slot === null || track === undefined) {
    cleanupDrag();
    return;
  }
  disarmClear();
  closeInlineMenu(true);
  stopMotion();
  clearVisualSettle();
  hoverIdx = null;
  syncHoveredRow();

  dragging = true;
  dragPending = false;
  dragClientY = clientY;
  dragDropIdx = dragFromIdx;
  const rect = slot.el.getBoundingClientRect();
  dragRowLeft = rect.left;
  dragRowWidth = rect.width;
  dragGrabOffsetY = clamp(clientY - rect.top, 0, rect.height);

  const ghost = document.createElement('div');
  ghost.className = dragFromIdx === player.queuePosition ? 'qr-drag-ghost playing' : 'qr-drag-ghost';
  ghost.style.width = `${Math.round(dragRowWidth)}px`;
  const playGlyph = document.createElement('span');
  playGlyph.className = 'ar-row-play';
  playGlyph.setAttribute('aria-hidden', 'true');
  playGlyph.innerHTML = ICON_PLAY_SM;
  const main = document.createElement('div');
  main.className = 'ar-row-main';
  const title = document.createElement('span');
  title.className = 'ar-row-title';
  title.textContent = track.title;
  main.append(title);
  ghost.append(playGlyph, main);
  roomEl?.append(ghost);
  dragGhostEl = ghost;
  positionDragGhost(clientY);

  songListEl?.classList.add('qr-dragging-list');
  updateAllDragShifts();
};

const commitDrag = (): void => {
  const from = dragFromIdx;
  const drop = dragDropIdx;
  cleanupDrag();
  suppressNextClick = true;
  requestAnimationFrame(() => {
    suppressNextClick = false;
  });
  if (from < 0 || drop < 0 || from === drop) {
    const target = clamp(from >= 0 ? from : centerIdx, 0, Math.max(0, railCount() - 1));
    startCurveToIndex(target, TAP_GLIDE_MS, 0);
    return;
  }
  const gap = drop > from ? drop + 1 : drop;
  ownReorder = true;
  player.moveTrack(from, gap);
  ownReorder = false;
  centerIdx = clamp(drop, 0, Math.max(0, railCount() - 1));
  refreshSlotsInPlace();
  startCurveToIndex(centerIdx, TAP_GLIDE_MS, 0);
  scheduleDisplayVisuals(true, true);
};

const flashInlineWord = (row: HTMLDivElement, text: string): void => {
  const inline = row.querySelector<HTMLDivElement>('.ar-row-inline');
  if (inline === null) return;
  clearMenuTimers();
  inline.replaceChildren();
  const span = document.createElement('span');
  span.className = 'ar-inline-flash';
  span.textContent = text;
  inline.append(span);
  menuFlashTimer = window.setTimeout(() => {
    menuFlashTimer = 0;
    finishCloseMenu(row);
  }, 680);
};

const renderInlineStep = (row: HTMLDivElement, idx: number, track: IndexedTrack): void => {
  const inline = row.querySelector<HTMLDivElement>('.ar-row-inline');
  if (inline === null) return;
  inline.replaceChildren();

  const addDot = (): void => {
    const dot = document.createElement('span');
    dot.className = 'ar-inline-sep';
    dot.setAttribute('aria-hidden', 'true');
    dot.textContent = '·';
    inline.append(dot);
  };

  const makeBtn = (label: string, onClick: () => void, extraClass?: string): HTMLButtonElement => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = extraClass !== undefined ? `ar-inline-opt ${extraClass}` : 'ar-inline-opt';
    btn.textContent = label;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      btn.blur();
      onClick();
    });
    return btn;
  };

  if (menuStep === 'main') {
    inline.append(
      makeBtn(
        'Remove',
        () => {
          finishCloseMenu(row);
          player.removeAt(idx);
        },
        'ar-inline-danger',
      ),
    );
    addDot();
    inline.append(
      makeBtn('Add to playlist', () => {
        menuStep = 'playlists';
        swapInlineStep(row, idx, track);
      }),
    );
    addDot();
    inline.append(makeBtn('Close', () => closeInlineMenu(false), 'ar-inline-close'));
    return;
  }

  const playlists = playlistsStore.list();
  const strip = document.createElement('div');
  strip.className = 'ar-inline-pl-strip';
  if (playlists.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'ar-inline-opt ar-inline-new';
    empty.textContent = 'No playlists yet';
    strip.append(empty);
  } else {
    playlists.forEach((pl, pIdx) => {
      if (pIdx > 0) {
        const dot = document.createElement('span');
        dot.className = 'ar-inline-sep';
        dot.setAttribute('aria-hidden', 'true');
        dot.textContent = '·';
        strip.append(dot);
      }
      const btn = makeBtn(pl.name, () => {
        void fileIntoPlaylist(pl.id, track).then((outcome) => {
          if (menuRowEl !== row) return;
          flashInlineWord(row, outcome === 'alreadyInPlaylist' ? 'Already there' : 'Added');
        });
      });
      strip.append(btn);
    });
  }
  const syncStripFade = (): void => {
    const overflow = strip.scrollWidth > strip.clientWidth + 1;
    strip.classList.toggle('fade-left', overflow && strip.scrollLeft > 1);
    strip.classList.toggle('fade-right', overflow && strip.scrollLeft < strip.scrollWidth - strip.clientWidth - 1);
  };
  strip.addEventListener('scroll', syncStripFade, { passive: true });
  strip.addEventListener(
    'wheel',
    (e) => {
      if (strip.scrollWidth <= strip.clientWidth + 2) return;
      e.preventDefault();
      e.stopPropagation();
      strip.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
      syncStripFade();
    },
    { passive: false },
  );

  inline.append(strip);
  addDot();
  inline.append(
    makeBtn('Back', () => {
      menuStep = 'main';
      swapInlineStep(row, idx, track);
    }),
  );
  requestAnimationFrame(syncStripFade);
};

let menuStepTimer = 0;

const swapInlineStep = (row: HTMLDivElement, idx: number, track: IndexedTrack): void => {
  const inline = row.querySelector<HTMLDivElement>('.ar-row-inline');
  if (inline === null) return;
  if (menuStepTimer !== 0) {
    window.clearTimeout(menuStepTimer);
    menuStepTimer = 0;
  }
  const noMotion = document.documentElement.classList.contains('no-motion');
  if (noMotion) {
    renderInlineStep(row, idx, track);
    return;
  }
  inline.classList.add('step-swap');
  inline.classList.remove('shown');
  menuStepTimer = window.setTimeout(() => {
    menuStepTimer = 0;
    if (menuRowEl !== row || menuClosing) return;
    renderInlineStep(row, idx, track);
    inline.classList.remove('step-swap');
    void inline.offsetWidth;
    inline.classList.add('shown');
  }, 90);
};

const openInlineMenu = (idx: number): void => {
  const slot = slotForIndex(idx);
  const track = queueTracks()[idx];
  if (slot === null || track === undefined) return;
  if (menuRowIdx === idx && menuRowEl === slot.el && !menuClosing) {
    closeInlineMenu(false);
    return;
  }
  disarmClear();
  closeInlineMenu(true);
  if (menuStepTimer !== 0) {
    window.clearTimeout(menuStepTimer);
    menuStepTimer = 0;
  }
  menuRowIdx = idx;
  menuRowEl = slot.el;
  menuStep = 'main';
  menuClosing = false;
  renderInlineStep(slot.el, idx, track);
  slot.el.classList.add('menu-open');
  const inline = slot.el.querySelector<HTMLDivElement>('.ar-row-inline');
  if (inline !== null) {
    const noMotion = document.documentElement.classList.contains('no-motion');
    if (noMotion) inline.classList.add('shown');
    else {
      menuStepTimer = window.setTimeout(() => {
        menuStepTimer = 0;
        if (menuRowEl === slot.el && !menuClosing) inline.classList.add('shown');
      }, 65);
    }
  }
};

const jumpAndPlayIndex = (idx: number): void => {
  const list = queueTracks();
  const track = list[idx];
  if (track === undefined) return;
  disarmClear();
  closeInlineMenu(true);
  if (idx === player.queuePosition) {
    if (player.playing) {
      openNowPlaying();
    } else {
      player.play();
    }
    return;
  }
  ownSelectId = track.id;
  hoverIdx = null;
  syncHoveredRow();
  player.playFrom(idx);
  ownSelectId = null;
  refreshSlotsInPlace();
  centerIdx = idx;
  syncCenteredRow();
  syncListCount();
  startCurveToIndex(idx, JUMP_GLIDE_MS, 0);
  scheduleDisplayVisuals(true, true);
};

const stepSong = (dir: 1 | -1, repeat: boolean): void => {
  if (!opened || closing || dragging || railCount() === 0) return;
  disarmClear();
  closeInlineMenu();
  clearVisualSettle();
  if (hoverIdx !== null || hoveredRowEl !== null) {
    hoverIdx = null;
    syncHoveredRow();
  }
  pointerArmed = false;
  lastPointerX = -1;
  lastPointerY = -1;

  if (repeat) {
    heldArrowDir = dir;
    holdFast = true;
    gliding = false;
    velocity = 0;
    lastHoldRepeatTs = performance.now();
    wakeAnim();
    return;
  }

  heldArrowDir = dir;
  holdFast = false;
  lastHoldRepeatTs = 0;
  const carry = gliding ? currentGlideVelocity() : velocity;
  const base = gliding ? nearestIndexForPos(glideEnd) : centerIdx;
  const next = clamp(base + dir, 0, railCount() - 1);
  centerIdx = next;
  syncCenteredRow();
  syncListCount();
  startCurveToIndex(next, TAP_GLIDE_MS, carry);
  if (!gliding) scheduleDisplayVisuals(true, true);
};

const open = (): boolean => {
  if (roomEl === null) return false;
  if (closeTimer !== 0) {
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  }
  window.clearTimeout(artCleanTimer);
  artCleanTimer = 0;
  clearCaptionTimers();
  if (settleRoomTimer !== 0) {
    window.clearTimeout(settleRoomTimer);
    settleRoomTimer = 0;
  }
  if (revealTimer !== 0) {
    window.clearTimeout(revealTimer);
    revealTimer = 0;
  }
  if (hostRevealTimer !== 0) {
    window.clearTimeout(hostRevealTimer);
    hostRevealTimer = 0;
  }
  if (summonCloseTimer !== 0) {
    window.clearTimeout(summonCloseTimer);
    summonCloseTimer = 0;
  }
  const wasOpen = opened && !closing;
  if (wasOpen) return false;

  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }

  closing = false;
  handoffActive = false;
  clearArmed = false;
  cleanupDrag();
  stopMotion();
  clearVisualSettle();
  if (closingMenuRowEl !== null) {
    finishCloseMenu(closingMenuRowEl);
    closingMenuRowEl = null;
  }
  closeInlineMenu(true);

  const fromSummon = searchRoomSurface.isOpen();
  if (songsRoomSurface.isOpen()) {
    hostedRoom = 'songs';
    seatedOver = true;
  } else if (playlistRiverSurface.isOpen()) {
    hostedRoom = 'playlist';
    seatedOver = true;
  } else if (mostPlayedRiverSurface.isOpen()) {
    hostedRoom = 'mostPlayed';
    seatedOver = true;
  } else if (artistRiverSurface.isOpen()) {
    hostedRoom = 'artist';
    seatedOver = true;
  } else {
    hostedRoom = null;
    seatedOver = false;
  }

  const fromLeft = fromSummon || hostedRoom !== null;
  const underFace = fromSummon
    ? searchRoomSurface.activeFace()
    : hostedRoom === 'songs'
      ? songsRoomSurface.activeFace()
      : hostedRoom === 'playlist'
        ? playlistRiverSurface.activeFace()
        : hostedRoom === 'mostPlayed'
          ? mostPlayedRiverSurface.activeFace()
          : hostedRoom === 'artist'
            ? artistRiverSurface.activeFace()
            : null;
  const shelfFace = !fromLeft ? shelfSurface.centerFace() : null;
  entryShelfTone = {
    palette: shelfFace?.palette ?? player.currentTrack?.palette ?? null,
    weights: shelfFace !== null ? shelfFace.weights : player.currentTrack?.paletteWeights,
  };

  opened = true;
  pointerArmed = false;
  lastPointerX = -1;
  lastPointerY = -1;
  lastClickKey = '';
  suppressNextDblClick = false;
  hoverIdx = null;

  const noMotion = document.documentElement.classList.contains('no-motion');
  const glideFromShelf = !fromLeft && !noMotion && shelfFace !== null;

  document.body.classList.add('queue-room-open');
  const fromRight =
    !fromSummon &&
    ((hostedRoom === 'songs' && songsRoomSurface.isLevel2()) ||
      (hostedRoom === 'artist' && artistRiverSurface.isLevel2()));
  roomEl.classList.remove('closing', 'handoff', 'handoff-chrome', 'handoff-return', 'fast-exit');
  roomEl.classList.toggle('from-left', fromLeft && !fromRight);
  roomEl.classList.toggle('from-right', fromRight);
  roomEl.classList.toggle('no-shelf-card', !fromLeft && shelfFace === null);

  if (fromSummon) {
    searchRoomSurface.setHandoffChrome(true);
    searchRoomSurface.setHandoff(true);
  } else if (hostedRoom === 'songs') {
    songsRoomSurface.setHandoff(true);
  } else if (hostedRoom === 'playlist') {
    playlistRiverSurface.setHandoff(true);
  } else if (hostedRoom === 'mostPlayed') {
    mostPlayedRiverSurface.setHandoff(true);
  } else if (hostedRoom === 'artist') {
    artistRiverSurface.setHandoff(true);
  }

  const startIdx = railCount() > 0 ? clamp(player.queuePosition, 0, railCount() - 1) : 0;
  const isEmpty = railCount() === 0;
  const targetApp = appearanceForTrack(isEmpty ? undefined : queueTracks()[startIdx]);

  const underHasFace = underFace !== null && (underFace.artUrl !== null || underFace.initial !== '');
  const sameLeftFace =
    fromLeft &&
    underHasFace &&
    !isEmpty &&
    underFace.artUrl === targetApp.artUrl &&
    underFace.initial === targetApp.initial;
  const crossfadeLeft = fromLeft && !noMotion && underHasFace && !sameLeftFace;

  if (glideFromShelf && shelfFace !== null) {
    updateFaceVisual(shelfFace.artUrl, shelfFace.initial, false, false, true);
    activeArtUrl = shelfFace.artUrl;
    activeInitial = shelfFace.initial;
    activeEmptyCard = false;
  } else if (crossfadeLeft && underFace !== null) {
    updateFaceVisual(underFace.artUrl, underFace.initial, false, false, true);
    activeArtUrl = underFace.artUrl;
    activeInitial = underFace.initial;
    activeEmptyCard = false;
  }

  activeVisualSig = '';
  renderVisuals(targetApp, {
    pushTheme: true,
    animate: false,
    force: true,
    deferFace: glideFromShelf || crossfadeLeft,
    syncDecode: fromLeft,
    emptyCard: isEmpty,
  });

  roomEl.classList.remove('open');
  roomEl.hidden = false;
  void roomEl.offsetWidth;
  rebuildWindowAt(startIdx);
  roomEl.classList.add('open');

  appBus.emit('queue-river-opened', {});

  if (fromSummon) {
    const finishSummon = (): void => {
      summonCloseTimer = 0;
      if (searchRoomSurface.isOpen()) searchRoomSurface.closeInstant();
      if (opened && !closing) {
        if (hostedRoom === 'songs') songsRoomSurface.setHandoff(true);
        else if (hostedRoom === 'playlist') playlistRiverSurface.setHandoff(true);
        else if (hostedRoom === 'mostPlayed') mostPlayedRiverSurface.setHandoff(true);
        else if (hostedRoom === 'artist') artistRiverSurface.setHandoff(true);
        const hostOnRight =
          (hostedRoom === 'songs' && songsRoomSurface.isLevel2()) ||
          (hostedRoom === 'artist' && artistRiverSurface.isLevel2());
        roomEl?.classList.toggle('from-left', hostedRoom !== null && !hostOnRight);
        roomEl?.classList.toggle('from-right', hostOnRight);
      }
    };
    if (noMotion) finishSummon();
    else summonCloseTimer = window.setTimeout(finishSummon, CLOSE_MS);
  }

  if (noMotion || seatedOver) {
    document.body.classList.add('room-settled');
  } else {
    settleRoomTimer = window.setTimeout(() => {
      settleRoomTimer = 0;
      if (opened && !closing) document.body.classList.add('room-settled');
    }, 450);
  }
  return true;
};

const close = (): boolean => {
  if (cancelDrag()) return true;
  if (!opened || closing) return false;
  clearVisualSettle();
  stopMotion();
  if (menuRowEl !== null) {
    clearMenuTimers();
    closingMenuRowEl = menuRowEl;
    menuRowEl = null;
    menuRowIdx = -1;
    menuStep = 'main';
    menuClosing = false;
  } else {
    closeInlineMenu(true);
  }
  disarmClear();
  if (summonCloseTimer !== 0) {
    window.clearTimeout(summonCloseTimer);
    summonCloseTimer = 0;
    if (searchRoomSurface.isOpen()) searchRoomSurface.closeInstant();
  }
  ++openFaceGen;
  closing = true;
  const fastExit = consumeFastExit();

  const targetHost = hostedRoom;
  let returnLayer: HTMLDivElement | null = null;
  if (targetHost !== null) {
    roomEl?.classList.add('from-left');
    const underFace =
      targetHost === 'songs'
        ? songsRoomSurface.activeFace()
        : targetHost === 'playlist'
          ? playlistRiverSurface.activeFace()
          : targetHost === 'mostPlayed'
            ? mostPlayedRiverSurface.activeFace()
            : artistRiverSurface.activeFace();
    const underHasFace = underFace.artUrl !== null || underFace.initial !== '';
    if (
      underHasFace &&
      faceEl !== null &&
      (activeEmptyCard || activeArtUrl !== underFace.artUrl || activeInitial !== underFace.initial)
    ) {
      faceEl.querySelector('.artist-room-return-face')?.remove();
      const cover = document.createElement('div');
      cover.className = 'artist-room-return-face';
      if (underFace.artUrl !== null) {
        const img = document.createElement('img');
        img.src = underFace.artUrl;
        img.alt = '';
        cover.append(img);
      } else {
        const init = document.createElement('span');
        init.className = 'artist-room-card-initial';
        init.textContent = underFace.initial;
        cover.append(init);
      }
      faceEl.append(cover);
      returnLayer = cover;
    }
  } else {
    roomEl?.classList.remove('from-left');
    const shelfFace = shelfSurface.centerFace();
    roomEl?.classList.toggle('no-shelf-card', shelfFace === null);
    if (shelfFace !== null && roomEl !== null) {
      const shelfColors = deriveArtistRoom(shelfFace.palette ?? null, shelfFace.weights);
      roomEl.style.setProperty('--room-ring', shelfFace.ring);
      roomEl.style.setProperty('--room-glow', shelfFace.glow);
      roomEl.style.setProperty('--room-card', shelfColors.cardFace);
      roomEl.style.setProperty('--room-card-ink', shelfColors.cardInk);
      if (shelfFace.palette !== null) {
        uiTheme.setShelfSelection(shelfFace.palette, shelfFace.weights);
        uiTheme.pushSelection(shelfFace.palette, shelfFace.weights);
      } else {
        uiTheme.clearShelfSelection();
        uiTheme.popSelection();
      }
      if (
        faceEl !== null &&
        (activeEmptyCard || activeArtUrl !== shelfFace.artUrl || activeInitial !== shelfFace.initial)
      ) {
        faceEl.querySelector('.artist-room-return-face')?.remove();
        const cover = document.createElement('div');
        cover.className = 'artist-room-return-face';
        if (shelfFace.artUrl !== null) {
          const img = document.createElement('img');
          img.src = shelfFace.artUrl;
          img.alt = '';
          cover.append(img);
        } else {
          const init = document.createElement('span');
          init.className = 'artist-room-card-initial';
          init.textContent = shelfFace.initial;
          cover.append(init);
        }
        faceEl.append(cover);
        returnLayer = cover;
      }
    } else {
      uiTheme.popSelection();
    }
  }

  document.body.classList.remove('queue-room-open');
  clearRoomSettled();
  appBus.emit('queue-river-closing', {});

  if (roomEl !== null) {
    if (returnLayer !== null) void roomEl.offsetWidth;
    roomEl.classList.remove('open');
    roomEl.classList.toggle('fast-exit', fastExit);
    roomEl.classList.add('closing');
    if (returnLayer !== null) returnLayer.classList.add('solid');
  }

  const noMotion = document.documentElement.classList.contains('no-motion');
  if (targetHost !== null && !noMotion) {
    const inPlaceRight = roomEl?.classList.contains('from-right') ?? false;
    if (hostRevealTimer !== 0) window.clearTimeout(hostRevealTimer);
    hostRevealTimer = window.setTimeout(() => {
      hostRevealTimer = 0;
      if (targetHost === 'songs') songsRoomSurface.revealFromHandoff();
      else if (targetHost === 'playlist') playlistRiverSurface.revealFromHandoff();
      else if (targetHost === 'mostPlayed') mostPlayedRiverSurface.revealFromHandoff();
      else artistRiverSurface.revealFromHandoff();
    }, fastExit ? 80 : inPlaceRight ? 120 : 150);
  }

  const finish = (): void => {
    closeTimer = 0;
    window.clearTimeout(artCleanTimer);
    artCleanTimer = 0;
    clearCaptionTimers();
    ++artSwapGen;
    if (closingMenuRowEl !== null) {
      finishCloseMenu(closingMenuRowEl);
      closingMenuRowEl = null;
    }
    if (hostRevealTimer !== 0) {
      window.clearTimeout(hostRevealTimer);
      hostRevealTimer = 0;
    }
    faceEl?.replaceChildren();
    if (roomEl !== null) {
      roomEl.classList.remove('closing', 'open', 'handoff', 'handoff-chrome', 'handoff-return', 'from-left', 'from-right', 'no-shelf-card', 'fast-exit');
      roomEl.hidden = true;
    }
    if (targetHost === 'songs') songsRoomSurface.setHandoff(false);
    else if (targetHost === 'playlist') playlistRiverSurface.setHandoff(false);
    else if (targetHost === 'mostPlayed') mostPlayedRiverSurface.setHandoff(false);
    else if (targetHost === 'artist') artistRiverSurface.setHandoff(false);
    opened = false;
    closing = false;
    lastClickKey = '';
    suppressNextDblClick = false;
    seatedOver = false;
    hostedRoom = null;
    handoffActive = false;
    activeVisualSig = '';
    activeArtUrl = null;
    activeInitial = '';
    activeEmptyCard = false;
    activeCaption = '';
    activeCaptionSub = '';
    clearRoomSettled();
    appBus.emit('queue-river-closed', {});
  };

  if (noMotion) finish();
  else closeTimer = window.setTimeout(finish, fastExit ? CLOSE_FAST_MS : CLOSE_MS);
  return true;
};

const closeInstant = (): void => {
  if (!opened && !closing) return;
  if (closeTimer !== 0) {
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  }
  if (settleRoomTimer !== 0) {
    window.clearTimeout(settleRoomTimer);
    settleRoomTimer = 0;
  }
  if (revealTimer !== 0) {
    window.clearTimeout(revealTimer);
    revealTimer = 0;
  }
  if (hostRevealTimer !== 0) {
    window.clearTimeout(hostRevealTimer);
    hostRevealTimer = 0;
  }
  if (summonCloseTimer !== 0) {
    window.clearTimeout(summonCloseTimer);
    summonCloseTimer = 0;
  }
  window.clearTimeout(artCleanTimer);
  artCleanTimer = 0;
  clearCaptionTimers();
  ++openFaceGen;
  ++artSwapGen;
  clearVisualSettle();
  stopMotion();
  closeInlineMenu(true);
  if (closingMenuRowEl !== null) {
    finishCloseMenu(closingMenuRowEl);
    closingMenuRowEl = null;
  }
  disarmClear();
  faceEl?.replaceChildren();
  document.body.classList.remove('queue-room-open');
  if (roomEl !== null) {
    roomEl.classList.remove(
      'closing',
      'open',
      'handoff',
      'handoff-chrome',
      'handoff-return',
      'from-left',
      'from-right',
      'no-shelf-card',
      'fast-exit',
    );
    roomEl.hidden = true;
  }
  const targetHost = hostedRoom;
  if (targetHost === 'songs') songsRoomSurface.setHandoff(false);
  else if (targetHost === 'playlist') playlistRiverSurface.setHandoff(false);
  else if (targetHost === 'mostPlayed') mostPlayedRiverSurface.setHandoff(false);
  else if (targetHost === 'artist') artistRiverSurface.setHandoff(false);
  opened = false;
  closing = false;
  lastClickKey = '';
  suppressNextDblClick = false;
  seatedOver = false;
  hostedRoom = null;
  handoffActive = false;
  activeVisualSig = '';
  activeArtUrl = null;
  activeInitial = '';
  activeEmptyCard = false;
  activeCaption = '';
  activeCaptionSub = '';
  clearRoomSettled();
  appBus.emit('queue-river-closed', {});
};

const initDom = (): void => {
  if (roomEl !== null) return;
  const root = document.createElement('div');
  root.id = 'queue-room';
  root.className = 'artist-room queue-room';
  root.hidden = true;

  const surface = document.createElement('div');
  surface.className = 'artist-room-surface';
  const grain = document.createElement('div');
  grain.className = 'artist-room-grain';
  surface.append(grain);

  const header = document.createElement('div');
  header.className = 'artist-room-header';

  const heading = document.createElement('div');
  heading.className = 'artist-room-heading';
  heading.textContent = 'Queue';

  const actions = document.createElement('div');
  actions.className = 'artist-room-actions';

  const shuffleBtn = document.createElement('button');
  shuffleBtn.type = 'button';
  shuffleBtn.className = 'ar-action-btn';
  shuffleBtn.dataset.action = 'shuffle';
  const shuffleIcon = document.createElement('span');
  shuffleIcon.className = 'ar-action-icon';
  shuffleIcon.innerHTML = ICON_SHUFFLE;
  const shuffleLabel = document.createElement('span');
  shuffleLabel.className = 'ar-action-label';
  shuffleLabel.textContent = 'Shuffle';
  shuffleBtn.append(shuffleIcon, shuffleLabel);
  shuffleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    shuffleBtn.blur();
    disarmClear();
    player.shuffleUpcoming();
  });

  const listCount = document.createElement('span');
  listCount.className = 'ar-list-count mono';

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'ar-action-btn';
  clearBtn.dataset.action = 'clear';
  const clearIcon = document.createElement('span');
  clearIcon.className = 'ar-action-icon';
  clearIcon.innerHTML = ICON_CLEAR;
  const clearLabel = document.createElement('span');
  clearLabel.className = 'ar-action-label';
  clearLabel.textContent = 'Clear';
  clearBtn.append(clearIcon, clearLabel);
  clearBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    clearBtn.blur();
    if (!clearArmed) {
      clearArmed = true;
      syncClearButton();
      return;
    }
    clearArmed = false;
    syncClearButton();
    player.clearQueueExceptCurrent();
    if (railCount() > 0) {
      const target = clamp(player.queuePosition, 0, railCount() - 1);
      rebuildWindowAt(target);
      scheduleDisplayVisuals(true, true);
    }
  });

  actions.append(shuffleBtn, listCount, clearBtn);
  header.append(heading, actions);

  const card = document.createElement('div');
  card.className = 'artist-room-card';
  const cardShadow = document.createElement('div');
  cardShadow.className = 'artist-room-card-shadow';
  const cardBloom = document.createElement('div');
  cardBloom.className = 'artist-room-card-bloom';
  const face = document.createElement('div');
  face.className = 'artist-room-card-face';
  card.append(cardShadow, cardBloom, face);

  const albumCaption = document.createElement('div');
  albumCaption.className = 'artist-room-album-caption';

  const rightStage = document.createElement('div');
  rightStage.className = 'artist-room-stage-right';

  const songViewport = document.createElement('div');
  songViewport.className = 'artist-song-viewport';

  const emptyMsg = document.createElement('div');
  emptyMsg.className = 'qr-empty-message';
  emptyMsg.textContent = 'No songs in queue';
  emptyMsg.hidden = true;

  const songList = document.createElement('div');
  songList.className = 'artist-song-list';

  songViewport.append(emptyMsg, songList);

  const listNav = document.createElement('div');
  listNav.className = 'ar-list-nav';
  listNav.hidden = true;
  listNav.addEventListener('click', (e) => e.stopPropagation());

  const firstNavBtn = document.createElement('button');
  firstNavBtn.type = 'button';
  firstNavBtn.className = 'ar-list-nav-btn';
  firstNavBtn.innerHTML = `<span class="ar-list-nav-icon">${ICON_FIRST}</span><span>First</span>`;
  firstNavBtn.addEventListener('click', () => {
    firstNavBtn.blur();
    jumpToIndex(0);
  });

  const currentNavBtn = document.createElement('button');
  currentNavBtn.type = 'button';
  currentNavBtn.className = 'ar-list-nav-btn';
  currentNavBtn.innerHTML = `<span class="ar-list-nav-icon">${ICON_CURRENT}</span><span>Current</span>`;
  currentNavBtn.addEventListener('click', () => {
    currentNavBtn.blur();
    const playPos = player.queuePosition;
    if (playPos >= 0 && playPos < railCount()) jumpToIndex(playPos);
  });

  listNav.append(firstNavBtn, currentNavBtn);
  rightStage.append(songViewport, listNav);

  root.addEventListener(
    'wheel',
    (e) => {
      if (!opened || closing || dragging) return;
      if (menuRowEl !== null && e.target instanceof Node && menuRowEl.contains(e.target)) {
        const strip = menuRowEl.querySelector<HTMLDivElement>('.ar-inline-pl-strip');
        if (strip !== null && strip.scrollWidth > strip.clientWidth + 1) {
          e.preventDefault();
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          strip.scrollLeft += delta;
          strip.classList.toggle('fade-left', strip.scrollLeft > 1);
          strip.classList.toggle('fade-right', strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1);
          return;
        }
      }
      if (railCount() <= 1) return;
      if (Math.abs(e.deltaY) < 0.5) return;
      e.preventDefault();
      disarmClear();
      closeInlineMenu();
      clearVisualSettle();
      pointerArmed = false;
      lastPointerX = -1;
      lastPointerY = -1;
      if (hoverIdx !== null || hoveredRowEl !== null) {
        hoverIdx = null;
        syncHoveredRow();
        syncListCount();
      }
      const carry = gliding ? currentGlideVelocity() : velocity;
      gliding = false;
      heldArrowDir = 0;
      holdFast = false;
      velocity = clamp(carry + e.deltaY * WHEEL_GAIN, -WHEEL_MAX, WHEEL_MAX);
      lastFlingAt = performance.now();
      wakeAnim();
    },
    { passive: false },
  );

  root.addEventListener('pointerdown', (e) => {
    if (!opened || closing) return;
    const target = e.target instanceof Element ? e.target : null;
    if (clearArmed && target?.closest('[data-action="clear"]') === null) {
      disarmClear();
    }
    if (menuRowEl !== null && target !== null && !menuRowEl.contains(target)) {
      closeInlineMenu();
    }
  });

  songList.addEventListener('pointerdown', (e) => {
    if (!opened || closing || e.button !== 0 || railCount() < 2) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target === null) return;
    if (target.closest('.ar-row-more, .ar-row-inline') !== null) return;
    const row = target.closest<HTMLDivElement>('.artist-song-row');
    if (row === null || row.classList.contains('menu-open')) return;
    const idx = Number(row.dataset.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= railCount()) return;
    dragPending = true;
    dragging = false;
    dragPointerId = e.pointerId;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragFromIdx = idx;
    dragDropIdx = idx;
  });

  window.addEventListener('pointermove', (e) => {
    if (!opened || closing) return;
    if (!dragPending && !dragging) return;
    if (e.pointerId !== dragPointerId) return;
    if (dragPending) {
      const dy = Math.abs(e.clientY - dragStartY);
      const dx = Math.abs(e.clientX - dragStartX);
      if (dy < DRAG_THRESHOLD_PX || dy < dx * 0.75) return;
      beginDrag(e.clientY);
    }
    if (!dragging) return;
    dragClientY = e.clientY;
    positionDragGhost(e.clientY);
    const nextDrop = computeDropIndex(e.clientY);
    if (nextDrop !== dragDropIdx) {
      dragDropIdx = nextDrop;
      updateAllDragShifts();
    }
    if (dragEdgeRaf === 0 && songViewportEl !== null) {
      const rect = songViewportEl.getBoundingClientRect();
      const zone = Math.max(32, rect.height * DRAG_EDGE_RATIO);
      if (e.clientY < rect.top + zone || e.clientY > rect.bottom - zone) {
        dragEdgeRaf = requestAnimationFrame(stepDragEdge);
      }
    }
  });

  window.addEventListener('pointerup', (e) => {
    if (!dragPending && !dragging) return;
    if (e.pointerId !== dragPointerId) return;
    if (dragging) {
      commitDrag();
    } else {
      dragPending = false;
      dragPointerId = -1;
      dragFromIdx = -1;
      dragDropIdx = -1;
    }
  });

  window.addEventListener('pointercancel', (e) => {
    if (e.pointerId === dragPointerId) cancelDrag();
  });

  window.addEventListener('blur', () => {
    releaseArrow();
    cancelDrag();
  });

  songList.addEventListener('pointermove', (e) => {
    if (!opened || closing || dragging || listMoving) return;
    const row = e.target instanceof Element ? e.target.closest<HTMLDivElement>('.artist-song-row') : null;
    if (row === null) return;
    if (menuRowEl !== null && row === menuRowEl) cancelMenuGrace();
    if (menuRowEl !== null && !menuClosing) return;
    if (!pointerArmed) {
      if (lastPointerX < 0) {
        lastPointerX = e.clientX;
        lastPointerY = e.clientY;
        return;
      }
      if (Math.hypot(e.clientX - lastPointerX, e.clientY - lastPointerY) < 4) return;
      pointerArmed = true;
    }
    lastPointerX = e.clientX;
    lastPointerY = e.clientY;
    const idx = Number(row.dataset.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= railCount()) return;
    if (hoverIdx !== idx) {
      hoverIdx = idx;
      syncHoveredRow();
      syncListCount();
      scheduleDisplayVisuals(false, true);
    }
  });

  songList.addEventListener('pointerleave', () => {
    if (!opened || closing || dragging) return;
    if (menuRowEl !== null) startMenuGrace();
    if (hoverIdx !== null || hoveredRowEl !== null) {
      hoverIdx = null;
      syncHoveredRow();
      syncListCount();
      scheduleDisplayVisuals(true, true);
    }
  });

  songList.addEventListener('click', (e) => {
    if (!opened || closing || dragging || suppressNextClick) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target === null) return;
    const more = target.closest('.ar-row-more');
    const row = target.closest<HTMLDivElement>('.artist-song-row');
    if (row === null) return;
    const idx = Number(row.dataset.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= railCount()) return;
    if (more !== null) {
      e.stopPropagation();
      openInlineMenu(idx);
      return;
    }
    if (target.closest('.ar-row-inline') !== null || row.classList.contains('menu-open')) return;
    const track = queueTracks()[idx];
    if (track === undefined) return;
    const clickKey = `${idx}:${track.id}`;
    if (e.detail === 2 && clickKey === lastClickKey) {
      suppressNextDblClick = false;
      return;
    }
    suppressNextDblClick = e.detail >= 2;
    lastClickKey = clickKey;
    jumpAndPlayIndex(idx);
  });

  songList.addEventListener('dblclick', (e) => {
    if (!opened || closing || dragging) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target === null || target.closest('.ar-row-more, .ar-row-inline') !== null) return;
    const row = target.closest<HTMLDivElement>('.artist-song-row');
    if (row === null || row.classList.contains('menu-open')) return;
    const idx = Number(row.dataset.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= railCount()) return;
    e.stopPropagation();
    const track = queueTracks()[idx];
    const clickKey = track !== undefined ? `${idx}:${track.id}` : '';
    if (suppressNextDblClick || (lastClickKey !== '' && clickKey !== lastClickKey)) {
      suppressNextDblClick = false;
      return;
    }
    suppressNextDblClick = false;
    lastClickKey = '';
    if (idx !== player.queuePosition) {
      ownSelectId = track?.id ?? null;
      player.playFrom(idx);
      ownSelectId = null;
      refreshSlotsInPlace();
    } else if (!player.playing) {
      player.play();
    }
    openNowPlaying();
  });

  songList.addEventListener('contextmenu', (e) => {
    if (!opened || closing || dragging) return;
    const row = e.target instanceof Element ? e.target.closest<HTMLDivElement>('.artist-song-row') : null;
    if (row === null) return;
    const idx = Number(row.dataset.index);
    if (!Number.isInteger(idx) || idx < 0 || idx >= railCount()) return;
    e.preventDefault();
    e.stopPropagation();
    openInlineMenu(idx);
  });

  window.addEventListener('resize', () => {
    if (!opened || closing) return;
    measureGeometry();
    if (railCount() > 0) {
      scrollPos = railMid(clamp(centerIdx, 0, railCount() - 1));
      applyListTransform();
    }
  });

  root.append(surface, header, card, albumCaption, rightStage);
  document.body.append(root);

  roomEl = root;
  cardEl = card;
  faceEl = face;
  captionEl = albumCaption;
  shuffleBtnEl = shuffleBtn;
  listCountEl = listCount;
  clearBtnEl = clearBtn;
  clearLabelEl = clearLabel;
  songViewportEl = songViewport;
  songListEl = songList;
  listNavEl = listNav;
  firstNavBtnEl = firstNavBtn;
  currentNavBtnEl = currentNavBtn;
  emptyMsgEl = emptyMsg;
};

export const queueRiverSurface = {
  open(): boolean {
    return open();
  },
  close(): boolean {
    return close();
  },
  closeInstant(): void {
    closeInstant();
  },
  toggle(): boolean {
    if (opened && !closing) {
      if (searchRoomSurface.isOpen()) return searchRoomSurface.close();
      return close();
    }
    return open();
  },
  isOpen(): boolean {
    return opened;
  },
  isClosing(): boolean {
    return closing;
  },
  isSeatedOver(): boolean {
    return seatedOver;
  },
  park(): void {
    cancelDrag();
    stopMotion();
    closeInlineMenu(true);
  },
  unpark(): void {
    if (!opened || closing) return;
    refreshSlotsInPlace();
    scheduleDisplayVisuals(true, false);
  },
  activeFace(): { artUrl: string | null; initial: string } {
    return { artUrl: activeEmptyCard ? null : activeArtUrl, initial: activeEmptyCard ? '' : activeInitial };
  },
  setHandoff(on: boolean): void {
    handoffActive = on;
    if (revealTimer !== 0) {
      window.clearTimeout(revealTimer);
      revealTimer = 0;
    }
    if (roomEl === null) return;
    if (on) {
      clearVisualSettle();
      stopMotion();
      closeInlineMenu(true);
      roomEl.classList.add('handoff', 'handoff-chrome');
      roomEl.classList.remove('handoff-return');
    } else {
      const wasChromeHidden = roomEl.classList.contains('handoff-chrome');
      roomEl.classList.remove('handoff', 'handoff-chrome');
      if (wasChromeHidden && opened && !closing) {
        roomEl.classList.add('handoff-return');
        revealTimer = window.setTimeout(() => {
          revealTimer = 0;
          roomEl?.classList.remove('handoff-return');
        }, 260);
      } else {
        roomEl.classList.remove('handoff-return');
      }
    }
  },
  revealFromHandoff(): void {
    if (roomEl === null || !handoffActive) return;
    roomEl.classList.add('handoff-return');
    roomEl.classList.remove('handoff-chrome');
    if (revealTimer !== 0) window.clearTimeout(revealTimer);
    revealTimer = window.setTimeout(() => {
      revealTimer = 0;
      roomEl?.classList.remove('handoff-return');
    }, 260);
  },
  activateCenter(): void {
    if (!opened || closing || dragging || railCount() === 0) return;
    const idx = hoverIdx !== null ? hoverIdx : centerIdx;
    jumpAndPlayIndex(clamp(idx, 0, railCount() - 1));
  },
  arrowStep(dir: 1 | -1, repeat = false): void {
    stepSong(dir, repeat);
  },
  arrowRelease(): void {
    releaseArrow();
  },
};

export function initQueueRiverSurface(): void {
  initDom();

  player.bus.on('trackChanged', ({ track }) => {
    if (!opened || closing || dragging) return;
    if (ownSelectId !== null && track !== null && track.id === ownSelectId) return;
    const pos = player.queuePosition;
    if (pos >= 0 && pos < railCount()) {
      hoverIdx = null;
      syncHoveredRow();
      centerIdx = pos;
      startCurveToIndex(pos, JUMP_GLIDE_MS, 0);
      refreshSlotsInPlace();
      syncCenteredRow();
      syncListCount();
      scheduleDisplayVisuals(true, true);
    } else {
      refreshSlotsInPlace();
      scheduleDisplayVisuals(true, true);
    }
  });

  player.bus.on('queueMutated', () => {
    if (!opened || closing || dragging || ownReorder) return;
    refreshSlotsInPlace();
    scheduleDisplayVisuals(true, true);
  });

  (window as unknown as { __queueRoom?: unknown }).__queueRoom = {
    open: () => queueRiverSurface.open(),
    close: () => queueRiverSurface.close(),
    toggle: () => queueRiverSurface.toggle(),
    isOpen: () => queueRiverSurface.isOpen(),
    seatedOver: () => seatedOver,
    dragging: () => dragging,
    centerIndex: () => centerIdx,
    hoverIndex: () => hoverIdx,
    playingIndex: () => player.queuePosition,
    count: () => railCount(),
    isEmpty: () => railCount() === 0,
    counterText: () => listCountEl?.textContent ?? '',
    clearArmed: () => clearArmed,
    clearDisabled: () => clearBtnEl?.disabled ?? true,
    shuffleDisabled: () => shuffleBtnEl?.disabled ?? true,
    titles: () => queueTracks().map((t) => t.title),
    playedCount: () => (player.queuePosition > 0 ? player.queuePosition : 0),
    clickRow: (idx: number) => jumpAndPlayIndex(idx),
  };
}
