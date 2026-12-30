import { appBus, armFastExit, consumeFastExit } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { mediaUrl, player } from '../core/player';
import { applyLyricsInk, deriveArtistRoom } from '../core/palette';
import { playCounts } from '../core/playCounts';
import { playlistsStore } from '../core/playlistsStore';
import { primaryOf } from '../core/searchIndex';
import {
  crownGlow,
  createPlaylistWithTrack,
  fileIntoPlaylist,
  libraryDelete,
  libraryForget,
  queueAppend,
  shuffledAvoidingHead,
} from '../core/songActions';
import { uiTheme } from '../core/uiTheme';
import { attachHoverLabel } from './hoverLabels';
import { ICON_CLOSE, ICON_CURRENT, ICON_FIRST, ICON_PLAY, ICON_SHUFFLE } from './icons';
import { openNowPlaying } from './overlay';
import type { IndexedTrack } from '../../shared/types';

const CLOSE_MS = 420;
const CLOSE_FAST_MS = 230;
const LEVEL2_EXIT_MS = 380;
const RAPID_EXIT_WINDOW_MS = 650;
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
const MENU_FADE_MS = 160;
const MENU_OPEN_DELAY_MS = 65;
const MENU_STEP_OUT_MS = 90;
const MENU_FLASH_MS = 680;
const FAREWELL_HOLD_MS = 350;
const FAREWELL_FADE_MS = 150;
const COLLAPSE_SHIFT_MS = 340;
const DRAG_THRESHOLD_PX = 6;
const DRAG_EDGE_RATIO = 0.22;
const DRAG_EDGE_SPEED = 420;
const WINDOW_HALF = 20;
const ROW_H_FALLBACK = 46;

const ICON_DOTS_V = `<svg viewBox="0 0 24 24" fill="currentColor" width="16" height="16" aria-hidden="true"><circle cx="12" cy="5.5" r="1.65"/><circle cx="12" cy="12" r="1.65"/><circle cx="12" cy="18.5" r="1.65"/></svg>`;
const ICON_PLAY_SM = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" width="20" height="20" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>`;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface TrackAppearance {
  albumLabel: string;
  captionSub?: string;
  artUrl: string | null;
  initial: string;
  palette: readonly string[] | null;
  weights: readonly number[] | undefined;
  sig: string;
  symbolHtml?: string;
  frown?: boolean;
}

export interface RoomView {
  key: string;
  label: string;
  tracks: IndexedTrack[];
  locked?: boolean;
}

export interface RoomEntrance {
  views: RoomView[];
  viewKey: string;
  startIdx: number;
  entranceFace?: TrackAppearance | null;
  crossfadeToViewFace?: boolean;
  seatedFromRoom?: boolean;
}

export interface RoomBodyProbe {
  isOpen(): boolean;
  closing(): boolean;
  phase(): 'closing' | 'open' | 'closed';
  centerIndex(): number;
  hoverIndex(): number | null;
  counterText(): string;
  viewKey(): string | null;
  setView(key: string): boolean;
  stepView(dir: 1 | -1): void;
  titles(): string[];
  ids(): string[];
  cardRect(): DOMRect | null;
  captionRect(): DOMRect | null;
  headingText(): string;
  albumLabel(): string;
  jumpToPlaying(): boolean;
}

export interface RoomReturnFace {
  artUrl: string | null;
  initial: string;
  palette: readonly string[] | null;
  weights: readonly number[] | undefined;
  ring?: string;
  glow?: string;
}

export interface RoomBodyConfig {
  rootId: string;
  rootExtraClass?: string;
  dotsId: string;
  bodyOpenClass: string;
  views: () => RoomView[];
  initialViewKey: () => string;
  viewLandingIndex: (tracks: IndexedTrack[]) => number;
  headingLeft: () => string;
  fallbackAppearance: () => TrackAppearance;
  appearanceFor: (track: IndexedTrack | undefined) => TrackAppearance | undefined;
  returnFace: () => RoomReturnFace | null;
  homeViewKey: () => string | null;
  emitOpened: () => void;
  emitClosing: () => void;
  emitClosed: () => void;
  onPlayCounts?: () => void;
  onLibraryChange?: () => 'close' | 'refresh' | null;
  singleHeading?: boolean;
  hideDots?: boolean;
  showArtistSubtitle?: boolean;
  allowEmpty?: boolean;
  emptyTitle?: string;
  emptySub?: string;
  menuMode?: 'library' | 'playlist';
  excludePlaylistId?: () => string | null;
  onRemoveTrack?: (track: IndexedTrack, index: number) => void;
  onReorder?: (fromIdx: number, dropIdx: number) => void;
  hideActions?: boolean;
  suppressPlayingHighlight?: boolean;
  hideListNav?: boolean;
  isRowPlaying?: (track: IndexedTrack, current: IndexedTrack) => boolean;
  noDblClick?: boolean;
  noDblClickFor?: (track: IndexedTrack) => boolean;
  onViewChange?: (viewKey: string) => void;
  hasRowMenu?: (track: IndexedTrack) => boolean;
  rowAction?: (track: IndexedTrack) => { kind: 'remove' | 'badge'; label: string; onClick?: () => void } | null;
  rowProgress?: (track: IndexedTrack) => number | null;
  onRowActivate?: (
    track: IndexedTrack,
    row: HTMLDivElement,
    index: number,
    helpers: { openMenu: () => void },
  ) => boolean | void;
  customMenu?: (
    track: IndexedTrack,
    rowIndex: number,
    helpers: {
      mkOpt: (label: string, onClick: (btn: HTMLButtonElement) => void, cls?: string) => HTMLButtonElement;
      mkDot: () => HTMLSpanElement;
      closeMenu: (instant?: boolean) => void;
      flashWord: (word: string, after?: () => void, opts?: { danger?: boolean; holdMs?: number }) => void;
    },
  ) => HTMLElement[] | null;
}

interface RowSlot {
  el: HTMLDivElement;
  titleEl: HTMLSpanElement;
  artistEl: HTMLSpanElement | null;
  progressWrapEl: HTMLSpanElement | null;
  progressFillEl: HTMLSpanElement | null;
  inlineEl: HTMLDivElement;
  sideEl: HTMLDivElement;
  sideSig: string;
  moreBtn: HTMLButtonElement;
  index: number;
  trackId: string;
}

export interface RoomBody {
  show(args: RoomEntrance): boolean;
  primeEntrance(args: { views: RoomView[]; viewKey: string; startIdx: number }): void;
  close(): boolean;
  closeInstant(): void;
  isOpen(): boolean;
  isBusy(): boolean;
  arrowStep(dir: 1 | -1, repeat?: boolean): void;
  arrowRelease(): void;
  stepView(dir: 1 | -1): void;
  activateCenter(): void;
  glideToTrack(id: string): boolean;
  jumpToPlayingTrack(): boolean;
  playAll(): void;
  shuffleAll(): void;
  park(): void;
  unpark(): void;
  setViews(next: RoomView[]): void;
  refreshKeepingId(): void;
  refreshInPlace(nextViews: RoomView[], targetIdx?: number): void;
  updateHeading(): void;
  forceView(key: string, idx: number): void;
  rerenderCentered(): void;
  activeViewKey(): string | null;
  activeFace(): { artUrl: string | null; initial: string };
  setHandoff(on: boolean): void;
  revealFromHandoff(): void;
  setLevel2(on: boolean): void;
  setDotsHidden(hidden: boolean): void;
  setSingleHeading(single: boolean): void;
  setActionsHidden(hidden: boolean): void;
  setEmptyText(title: string): void;
  probe: RoomBodyProbe;
}

export function createRoomBody(config: RoomBodyConfig): RoomBody {
  let roomEl: HTMLDivElement | null = null;
  let headerEl: HTMLElement | null = null;
  let faceEl: HTMLDivElement | null = null;
  let cardEl: HTMLDivElement | null = null;
  let albumCaptionEl: HTMLDivElement | null = null;
  let headArtistEl: HTMLSpanElement | null = null;
  let headDashEl: HTMLSpanElement | null = null;
  let headViewEl: HTMLSpanElement | null = null;
  let playBtnEl: HTMLButtonElement | null = null;
  let listCountEl: HTMLSpanElement | null = null;
  let shuffleBtnEl: HTMLButtonElement | null = null;
  let songViewportEl: HTMLDivElement | null = null;
  let songListEl: HTMLDivElement | null = null;
  let listNavEl: HTMLDivElement | null = null;
  let firstNavBtnEl: HTMLButtonElement | null = null;
  let currentNavBtnEl: HTMLButtonElement | null = null;
  let emptyStateEl: HTMLDivElement | null = null;
  let modeDotsEl: HTMLDivElement | null = null;

  let opened = false;
  let closing = false;
  let closeTimer = 0;
  let settleRoomTimer = 0;
  let closeCalls = 0;
  let swapTimer = 0;
  let swapGen = 0;
  let artSwapGen = 0;
  let artCleanTimer = 0;
  let captionMainSwapGen = 0;
  let captionSubSwapGen = 0;
  let captionMainCleanTimer = 0;
  let captionSubCleanTimer = 0;
  let visualSettleTimer = 0;
  let listMoving = false;

  let rowH = ROW_H_FALLBACK;
  let listTotalH = 0;
  let windowStart = 0;
  let windowEnd = -1;
  let centeredRowEl: HTMLDivElement | null = null;
  let hoveredRowEl: HTMLDivElement | null = null;
  let vpHeight = 0;
  let scrollPos = 0;
  let velocity = 0;
  let gliding = false;
  let glideFrom = 0;
  let glideDelta = 0;
  let glideEnd = 0;
  let glideStart = 0;
  let glideDuration = 320;
  let glideM = 0;
  let lastFlingAt = 0;
  let heldArrowDir: 1 | -1 | 0 = 0;
  let holdFast = false;
  let lastHoldRepeatTs = 0;
  let animRaf = 0;
  let animLastTs = 0;

  let views: RoomView[] = [];
  let viewIdx = 0;
  let activeArtUrl: string | null = null;
  let activeInitial = '';
  let activeSymbolHtml: string | undefined;
  let activeFrown = false;
  let activeAlbumLabel = '';
  let activeCaptionSub = '';
  let activeVisualSig = '';
  let singleHeadingOverride: boolean | null = null;
  let centerIdx = 0;
  let hoverIdx: number | null = null;
  let pointerArmed = false;
  let lastPointerX = -1;
  let lastPointerY = -1;
  let lastClickKey = '';
  let suppressNextDblClick = false;
  let activeRows: RowSlot[] = [];
  const spareSlots: RowSlot[] = [];
  const slotByEl = new WeakMap<HTMLDivElement, RowSlot>();

  let openMenuRow: HTMLDivElement | null = null;
  let closingHiddenRow: HTMLDivElement | null = null;
  let menuFlashTimer = 0;
  let flashCleanupTimer = 0;
  let menuLeaveTimer = 0;
  let menuFlashing = false;
  let farewellActive = false;
  let pendingFlashAfter: (() => void) | null = null;
  let pendingCollapseTrackId: string | null = null;
  let pendingCollapseIdx = -1;
  let collapseShiftTimer = 0;
  let menuWired = false;
  let menuTeardownTimer = 0;
  let menuStepTimer = 0;
  let menuFadingOut = false;
  let handoffReturnTimer = 0;
  let level2CaptionSwapTimer = 0;
  let level2CaptionInTimer = 0;
  let level2ExitTimer = 0;
  let bufferedCloseAfterLevel2 = false;
  let lastLevel2ExitAt = 0;
  let pendingLevel2Caption: { label: string; sub: string } | null = null;
  let nameFieldExit: (() => void) | null = null;
  let dragPending = false;
  let dragging = false;
  let dragPointerId = -1;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragClientY = 0;
  let dragFromIdx = -1;
  let dragDropIdx = -1;
  let dragGrabOffsetY = 0;
  let dragRowLeft = 0;
  let dragRowWidth = 0;
  let dragGhostEl: HTMLDivElement | null = null;
  let dragEdgeRaf = 0;
  let dragEdgeLastTs = 0;
  let suppressNextClick = false;

  const activeTracks = (): IndexedTrack[] => views[viewIdx]?.tracks ?? [];

  const activeView = (): RoomView | undefined => views[viewIdx];

  const settleEmptyView = (): void => {
    if (views.length === 0) return;
    const cur = views[viewIdx];
    if (cur !== undefined && cur.tracks.length > 0 && !cur.locked) return;
    const first = views.findIndex((v) => v.tracks.length > 0 && !v.locked);
    if (first >= 0) viewIdx = first;
  };

  const appearanceForTrack = (track: IndexedTrack | undefined): TrackAppearance => {
    if (track !== undefined) {
      const found = config.appearanceFor(track);
      if (found !== undefined) return found;
    }
    return config.fallbackAppearance();
  };

  const currentDisplayTrack = (): IndexedTrack | undefined => {
    const list = activeTracks();
    if (list.length === 0) return undefined;
    if (hoverIdx !== null && hoverIdx >= 0 && hoverIdx < list.length) return list[hoverIdx];
    const clamped = Math.max(0, Math.min(list.length - 1, centerIdx));
    return list[clamped];
  };

  const clearVisualSettle = (): void => {
    if (visualSettleTimer !== 0) {
      window.clearTimeout(visualSettleTimer);
      visualSettleTimer = 0;
    }
  };

  const setListMoving = (next: boolean): void => {
    if (listMoving === next) return;
    listMoving = next;
    songListEl?.classList.toggle('moving', next);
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

  const clearCollapseShift = (): void => {
    if (collapseShiftTimer !== 0) {
      window.clearTimeout(collapseShiftTimer);
      collapseShiftTimer = 0;
    }
    for (const slot of activeRows) {
      slot.el.classList.remove('ar-shift', 'ar-collapse');
      slot.el.style.transform = '';
    }
  };

  const stopMotion = (): void => {
    clearCollapseShift();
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

  const flushPendingFlash = (): void => {
    if (menuFlashTimer !== 0) {
      window.clearTimeout(menuFlashTimer);
      menuFlashTimer = 0;
    }
    if (flashCleanupTimer !== 0) {
      window.clearTimeout(flashCleanupTimer);
      flashCleanupTimer = 0;
    }
    const fn = pendingFlashAfter;
    pendingFlashAfter = null;
    if (fn !== null) fn();
  };

  const clearMenuRow = (row: HTMLDivElement): void => {
    row.classList.remove('menu-open');
    const host = row.querySelector<HTMLDivElement>('.ar-row-inline');
    if (host !== null) {
      host.classList.remove('shown', 'step-swap');
      host.replaceChildren();
    }
  };

  const closeInlineMenu = (instant = false): void => {
    if (!instant && farewellActive) return;
    if (menuFlashTimer !== 0) {
      window.clearTimeout(menuFlashTimer);
      menuFlashTimer = 0;
    }
    if (flashCleanupTimer !== 0) {
      window.clearTimeout(flashCleanupTimer);
      flashCleanupTimer = 0;
    }
    if (menuLeaveTimer !== 0) {
      window.clearTimeout(menuLeaveTimer);
      menuLeaveTimer = 0;
    }
    if (menuStepTimer !== 0) {
      window.clearTimeout(menuStepTimer);
      menuStepTimer = 0;
    }
    menuFlashing = false;
    farewellActive = false;
    nameFieldExit = null;
    if (instant) flushPendingFlash();
    else pendingFlashAfter = null;
    if (openMenuRow === null) return;
    const row = openMenuRow;
    if (menuTeardownTimer !== 0) {
      window.clearTimeout(menuTeardownTimer);
      menuTeardownTimer = 0;
    }
    if (instant) {
      openMenuRow = null;
      menuFadingOut = false;
      clearMenuRow(row);
      return;
    }
    menuFadingOut = true;
    const host = row.querySelector<HTMLDivElement>('.ar-row-inline');
    if (host !== null) host.classList.remove('shown');
    menuTeardownTimer = window.setTimeout(() => {
      menuTeardownTimer = 0;
      if (openMenuRow !== row) return;
      openMenuRow = null;
      menuFadingOut = false;
      clearMenuRow(row);
    }, MENU_FADE_MS);
  };

  const reviveInlineMenu = (row: HTMLDivElement): void => {
    if (menuTeardownTimer !== 0) {
      window.clearTimeout(menuTeardownTimer);
      menuTeardownTimer = 0;
    }
    if (menuStepTimer !== 0) {
      window.clearTimeout(menuStepTimer);
      menuStepTimer = 0;
    }
    menuFadingOut = false;
    const host = row.querySelector<HTMLDivElement>('.ar-row-inline');
    if (host !== null) {
      host.classList.remove('step-swap');
      host.classList.add('shown');
    }
  };

  const ensureMenuWired = (): void => {
    if (menuWired) return;
    menuWired = true;
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (openMenuRow === null || farewellActive) return;
        if (openMenuRow.contains(e.target as Node)) return;
        closeInlineMenu();
      },
      true,
    );
    window.addEventListener(
      'keydown',
      (e) => {
        if (openMenuRow === null || e.key !== 'Escape' || nameFieldExit === null) return;
        e.preventDefault();
        e.stopPropagation();
        const exit = nameFieldExit;
        nameFieldExit = null;
        exit();
      },
      true,
    );
  };

  const openInlineMenu = (row: HTMLDivElement, track: IndexedTrack, rowIndex: number): void => {
    if (menuFlashing || farewellActive) return;
    if (config.hasRowMenu !== undefined && !config.hasRowMenu(track)) return;
    ensureMenuWired();
    if (openMenuRow === row) {
      if (menuFadingOut) {
        reviveInlineMenu(row);
        return;
      }
      closeInlineMenu();
      return;
    }
    if (openMenuRow !== null) closeInlineMenu(true);
    const host = row.querySelector<HTMLDivElement>('.ar-row-inline');
    if (host === null) return;
    openMenuRow = row;
    menuFadingOut = false;
    row.classList.add('menu-open');
    host.classList.remove('shown');

    const mkDot = (): HTMLSpanElement => {
      const sep = document.createElement('span');
      sep.className = 'ar-inline-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      return sep;
    };

    const mkOpt = (label: string, onClick: (btn: HTMLButtonElement) => void, cls = ''): HTMLButtonElement => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cls === '' ? 'ar-inline-opt' : `ar-inline-opt ${cls}`;
      btn.textContent = label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        btn.blur();
        onClick(btn);
      });
      return btn;
    };

    const swapStep = (build: () => void, animate = true): void => {
      if (menuStepTimer !== 0) {
        window.clearTimeout(menuStepTimer);
        menuStepTimer = 0;
      }
      const noMotion = document.documentElement.classList.contains('no-motion');
      if (!animate || noMotion) {
        host.classList.remove('step-swap');
        build();
        if (noMotion) {
          host.classList.add('shown');
        } else {
          menuStepTimer = window.setTimeout(() => {
            menuStepTimer = 0;
            if (openMenuRow === row && !menuFadingOut) host.classList.add('shown');
          }, MENU_OPEN_DELAY_MS);
        }
        return;
      }
      host.classList.add('step-swap');
      host.classList.remove('shown');
      menuStepTimer = window.setTimeout(() => {
        menuStepTimer = 0;
        if (openMenuRow !== row || menuFadingOut) return;
        build();
        host.classList.remove('step-swap');
        void host.offsetWidth;
        host.classList.add('shown');
      }, MENU_STEP_OUT_MS);
    };

    const flashWord = (
      word: string,
      after?: () => void,
      opts?: { danger?: boolean; holdMs?: number },
    ): void => {
      if (menuLeaveTimer !== 0) {
        window.clearTimeout(menuLeaveTimer);
        menuLeaveTimer = 0;
      }
      if (menuStepTimer !== 0) {
        window.clearTimeout(menuStepTimer);
        menuStepTimer = 0;
      }
      if (menuFlashTimer !== 0) {
        window.clearTimeout(menuFlashTimer);
        menuFlashTimer = 0;
      }
      if (flashCleanupTimer !== 0) {
        window.clearTimeout(flashCleanupTimer);
        flashCleanupTimer = 0;
      }
      menuFlashing = true;
      farewellActive = after !== undefined;
      nameFieldExit = null;
      pendingFlashAfter = after ?? null;
      const noMotion = document.documentElement.classList.contains('no-motion');
      const runFlash = (): void => {
        if (openMenuRow !== row) return;
        host.classList.remove('step-swap');
        host.classList.add('shown');
        host.replaceChildren();
        const note = document.createElement('span');
        note.className = opts?.danger === true ? 'ar-inline-flash danger' : 'ar-inline-flash';
        note.textContent = word;
        host.append(note);
        if (noMotion) {
          note.classList.add('shown');
        } else {
          requestAnimationFrame(() => {
            if (openMenuRow === row && menuFlashing) note.classList.add('shown');
          });
        }
        const holdMs = opts?.holdMs ?? (after !== undefined ? FAREWELL_HOLD_MS : MENU_FLASH_MS);
        menuFlashTimer = window.setTimeout(() => {
          menuFlashTimer = 0;
          if (after === undefined) {
            menuFlashing = false;
            farewellActive = false;
            closeInlineMenu();
            return;
          }
          const fadeMs = noMotion ? 0 : FAREWELL_FADE_MS;
          if (fadeMs > 0) note.classList.remove('shown');
          menuFlashTimer = window.setTimeout(() => {
            menuFlashTimer = 0;
            menuFlashing = false;
            farewellActive = false;
            pendingCollapseTrackId = track.id;
            pendingCollapseIdx = rowIndex;
            const fn = pendingFlashAfter;
            pendingFlashAfter = null;
            fn?.();
            flashCleanupTimer = window.setTimeout(() => {
              flashCleanupTimer = 0;
              if (openMenuRow === row) closeInlineMenu(true);
            }, 1200);
          }, fadeMs);
        }, holdMs);
      };
      if (noMotion) {
        runFlash();
      } else {
        host.classList.add('step-swap');
        host.classList.remove('shown');
        menuStepTimer = window.setTimeout(() => {
          menuStepTimer = 0;
          runFlash();
        }, MENU_STEP_OUT_MS);
      }
    };

    const showStepOne = (animate = true): void => {
      swapStep(() => {
        if (config.customMenu !== undefined) {
          const custom = config.customMenu(track, rowIndex, {
            mkOpt,
            mkDot,
            closeMenu: closeInlineMenu,
            flashWord,
          });
          if (custom !== null) host.replaceChildren(...custom);
          return;
        }
        if (config.menuMode === 'playlist') {
          host.replaceChildren(
            mkOpt(
              'Remove',
              () => {
                closeInlineMenu(true);
                config.onRemoveTrack?.(track, rowIndex);
              },
              'ar-inline-danger',
            ),
            mkDot(),
            mkOpt('Add to playlist', () => showPlaylistStep()),
            mkDot(),
            mkOpt('Close', () => closeInlineMenu(), 'ar-inline-close'),
          );
          return;
        }
        host.replaceChildren(
          mkOpt('Add to queue', () => {
            const outcome = queueAppend(track);
            flashWord(outcome === 'already' ? 'Already there' : 'Added');
          }),
          mkDot(),
          mkOpt('Add to playlist', () => showPlaylistStep()),
          mkDot(),
          mkOpt('More', () => showStepTwo()),
          mkDot(),
          mkOpt('Close', () => closeInlineMenu(), 'ar-inline-close'),
        );
      }, animate);
    };

    const mkPlStrip = (): { strip: HTMLDivElement; sync: () => void } => {
      const strip = document.createElement('div');
      strip.className = 'ar-inline-pl-strip';
      const syncStripFade = (): void => {
        const fadeLeft = strip.scrollLeft > 1;
        const fadeRight = strip.scrollWidth - strip.clientWidth - strip.scrollLeft > 1;
        strip.classList.toggle('fade-left', fadeLeft);
        strip.classList.toggle('fade-right', fadeRight);
      };
      strip.addEventListener(
        'wheel',
        (e) => {
          if (strip.scrollWidth <= strip.clientWidth) return;
          e.preventDefault();
          e.stopPropagation();
          const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
          strip.scrollLeft += delta;
          syncStripFade();
        },
        { passive: false },
      );
      strip.addEventListener('scroll', syncStripFade, { passive: true });
      return { strip, sync: syncStripFade };
    };

    const showPlaylistStep = (): void => {
      nameFieldExit = null;
      swapStep(() => {
        const { strip, sync } = mkPlStrip();
        const skipId = config.excludePlaylistId?.() ?? null;
        strip.append(mkOpt('New playlist', () => showNameStep(), 'ar-inline-new'));
        playlistsStore.list().forEach((pl) => {
          if (skipId !== null && pl.id === skipId) return;
          strip.append(mkDot());
          strip.append(
            mkOpt(pl.name, () => {
              void fileIntoPlaylist(pl.id, track).then((outcome) => {
                if (openMenuRow !== row) return;
                flashWord(outcome === 'alreadyInPlaylist' ? 'Already there' : 'Added');
              });
            }),
          );
        });
        host.replaceChildren(strip, mkDot(), mkOpt('Back', () => showStepOne()));
        requestAnimationFrame(sync);
      });
    };

    const showNameStep = (): void => {
      nameFieldExit = () => showPlaylistStep();
      swapStep(() => {
        const { strip, sync } = mkPlStrip();
        const field = document.createElement('div');
        field.className = 'ar-inline-namefield';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'ar-inline-input';
        input.spellcheck = false;
        input.setAttribute('aria-label', 'New playlist name');
        const ghost = document.createElement('span');
        ghost.className = 'ar-inline-ghost';
        ghost.setAttribute('aria-hidden', 'true');
        ghost.textContent = 'Pick a name';
        field.append(input, ghost);
        strip.append(field);
        field.addEventListener('pointerdown', (e) => {
          if (e.target === input) return;
          e.preventDefault();
          input.focus({ preventScroll: true });
        });
        let committing = false;
        const refuse = (): void => {
          input.classList.remove('ar-refused');
          void input.offsetWidth;
          input.classList.add('ar-refused');
          window.setTimeout(() => input.classList.remove('ar-refused'), 480);
        };
        const commitName = (): void => {
          if (committing) return;
          const name = input.value.trim();
          if (name === '') return;
          committing = true;
          void createPlaylistWithTrack(name, track).then((outcome) => {
            committing = false;
            if (openMenuRow !== row) return;
            if (outcome === 'nameTaken') {
              if (nameFieldExit === null) return;
              refuse();
              return;
            }
            flashWord('Added');
          });
        };
        input.addEventListener('input', () => {
          ghost.classList.toggle('melted', input.value.length > 0);
          if (input.selectionStart !== input.value.length) return;
          strip.scrollLeft = strip.scrollWidth;
          sync();
        });
        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            commitName();
          }
        });
        host.replaceChildren(strip, mkDot(), mkOpt('Cancel', () => showPlaylistStep()));
        requestAnimationFrame(() => {
          sync();
          input.focus({ preventScroll: true });
        });
      });
    };

    const showStepTwo = (): void => {
      swapStep(() => {
        let armed = false;
        host.replaceChildren(
          mkOpt('Hide', () => {
            flashWord(
              'Song hidden.',
              () => {
                void libraryForget(track);
              },
              { holdMs: FAREWELL_HOLD_MS },
            );
          }),
          mkDot(),
          mkOpt(
            'Delete',
            (btn) => {
              if (!armed) {
                armed = true;
                btn.textContent = 'Confirm?';
                btn.classList.add('armed');
                return;
              }
              flashWord(
                'Song deleted.',
                () => {
                  void libraryDelete(track);
                },
                { danger: true, holdMs: FAREWELL_HOLD_MS },
              );
            },
            'ar-inline-danger',
          ),
          mkDot(),
          mkOpt('Back', () => showStepOne()),
        );
      });
    };

    showStepOne(false);
  };

  const syncActionGlow = (): void => {
    if (playBtnEl === null || shuffleBtnEl === null) return;
    const list = activeTracks();
    const glow = opened ? crownGlow(list.map((t) => t.id)) : null;
    playBtnEl.classList.toggle('lit', glow === 'play');
    shuffleBtnEl.classList.toggle('lit', glow === 'shuffle');
    const empty = list.length === 0;
    playBtnEl.disabled = empty;
    shuffleBtnEl.disabled = empty;
  };

  const syncPlayingRow = (): void => {
    if (config.suppressPlayingHighlight === true) return;
    const cur = player.currentTrack;
    const curId = cur?.id ?? null;
    const list = activeTracks();
    for (const slot of activeRows) {
      const track = list[slot.index];
      const playing =
        cur !== null &&
        (slot.trackId === curId || (track !== undefined && config.isRowPlaying?.(track, cur) === true));
      slot.el.classList.toggle('playing', playing);
    }
  };

  const syncCenteredRow = (): void => {
    if (centeredRowEl !== null) centeredRowEl.classList.remove('centered');
    centeredRowEl = activeRows[centerIdx - windowStart]?.el ?? null;
    if (centeredRowEl !== null) centeredRowEl.classList.add('centered');
  };

  const syncHoveredRow = (): void => {
    if (hoveredRowEl !== null) hoveredRowEl.classList.remove('hovered');
    hoveredRowEl = hoverIdx !== null ? (activeRows[hoverIdx - windowStart]?.el ?? null) : null;
    if (hoveredRowEl !== null) hoveredRowEl.classList.add('hovered');
    songListEl?.classList.toggle('hovering', hoveredRowEl !== null);
  };

  const findPlayingIdx = (): number => {
    const cur = player.currentTrack;
    if (cur === null) return -1;
    const list = activeTracks();
    const exact = list.findIndex((t) => t.id === cur.id);
    if (exact >= 0) return exact;
    if (config.isRowPlaying !== undefined) {
      return list.findIndex((t) => config.isRowPlaying!(t, cur));
    }
    return -1;
  };

  const syncListNav = (): void => {
    if (listNavEl === null || firstNavBtnEl === null || currentNavBtnEl === null) return;
    if (config.hideListNav === true) {
      listNavEl.hidden = true;
      return;
    }
    const total = activeTracks().length;
    if (total <= 1) {
      listNavEl.hidden = true;
      return;
    }
    listNavEl.hidden = false;
    const effectiveIdx = gliding ? nearestIndexForPos(glideEnd) : centerIdx;
    firstNavBtnEl.disabled = effectiveIdx === 0;
    const playingIdx = findPlayingIdx();
    const hasCurrent = playingIdx >= 0;
    currentNavBtnEl.disabled = !hasCurrent || effectiveIdx === playingIdx;
  };

  const jumpToIndex = (targetIdx: number): void => {
    if (!opened || closing || farewellActive) return;
    const total = activeTracks().length;
    if (total === 0) return;
    const idx = clamp(targetIdx, 0, total - 1);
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
    const list = activeTracks();
    const total = list.length;
    if (total === 0) {
      listCountEl.textContent = '';
      listCountEl.style.width = '0';
      return;
    }
    const digits = String(total).length;
    const chars = digits * 2 + 3;
    listCountEl.style.width = `calc(${chars}ch + ${chars} * 0.14em)`;
    const activeIdx =
      hoverIdx !== null && hoverIdx >= 0 && hoverIdx < total
        ? hoverIdx
        : Math.max(0, Math.min(total - 1, centerIdx));
    listCountEl.textContent = `${activeIdx + 1} / ${total}`;
  };

  const rebuildDots = (list: readonly RoomView[]): void => {
    if (modeDotsEl === null) return;
    modeDotsEl.replaceChildren();
    for (const view of list) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'mode-dot';
      dot.dataset.view = view.key;
      dot.setAttribute('aria-label', view.label);
      attachHoverLabel(dot, view.label, 'left');
      dot.addEventListener('click', () => {
        dot.blur();
        const at = views.findIndex((v) => v.key === view.key);
        const live = at >= 0 ? views[at] : undefined;
        if (live === undefined || live.locked === true || live.tracks.length === 0) {
          if (live?.locked === true) {
            dot.classList.remove('reject-shake');
            void dot.offsetWidth;
            dot.classList.add('reject-shake');
            window.setTimeout(() => dot.classList.remove('reject-shake'), 340);
          }
          return;
        }
        setView(view.key, true);
      });
      modeDotsEl.append(dot);
    }
  };

  const syncModeDots = (): void => {
    if (modeDotsEl === null || modeDotsEl.hidden) return;
    const existing = Array.from(modeDotsEl.children) as HTMLButtonElement[];
    const mismatch =
      existing.length !== views.length ||
      existing.some((dot, i) => dot.dataset.view !== views[i]?.key);
    if (mismatch) rebuildDots(views);
    const children = Array.from(modeDotsEl.children);
    for (let i = 0; i < children.length; i += 1) {
      const dot = children[i] as HTMLButtonElement;
      const view = views[i];
      dot.classList.toggle('active', i === viewIdx);
      dot.classList.toggle('locked', view?.locked === true);
    }
  };

  const renderHeading = (): void => {
    if (headArtistEl === null || headViewEl === null) return;
    const isSingle = singleHeadingOverride ?? config.singleHeading === true;
    if (isSingle) {
      headArtistEl.hidden = true;
      if (headDashEl !== null) headDashEl.hidden = true;
      headViewEl.textContent = config.headingLeft();
      return;
    }
    headArtistEl.hidden = false;
    if (headDashEl !== null) headDashEl.hidden = false;
    headArtistEl.textContent = config.headingLeft();
    headViewEl.textContent = activeView()?.label ?? '';
  };

  const syncEmptyState = (animate = false): void => {
    if (songViewportEl === null || songListEl === null || emptyStateEl === null) return;
    const empty = config.allowEmpty === true && railCount() === 0;
    songViewportEl.classList.toggle('empty-center', empty);
    songListEl.hidden = empty;
    if (!empty) {
      emptyStateEl.classList.remove('shown', 'instant');
      emptyStateEl.hidden = true;
      return;
    }
    const noMotion = document.documentElement.classList.contains('no-motion');
    const wasHidden = emptyStateEl.hidden;
    emptyStateEl.hidden = false;
    if (!animate || noMotion) {
      emptyStateEl.classList.add('instant', 'shown');
      return;
    }
    if (wasHidden) {
      emptyStateEl.classList.remove('instant', 'shown');
      void emptyStateEl.offsetWidth;
      requestAnimationFrame(() => {
        if (emptyStateEl !== null && !emptyStateEl.hidden) emptyStateEl.classList.add('shown');
      });
    }
  };

  const makeFaceLayer = (
    artUrl: string | null,
    initial: string,
    syncDecode = false,
    emptyCard = false,
    symbolHtml?: string,
    frown?: boolean,
  ): { layer: HTMLDivElement; img: HTMLImageElement | null } => {
    const layer = document.createElement('div');
    const tinted = frown === true || symbolHtml !== undefined || artUrl === null;
    const useEmpty = emptyCard && !tinted;
    layer.className = useEmpty ? 'ar-face-layer ar-face-empty' : tinted ? 'ar-face-layer ar-face-tinted' : 'ar-face-layer';
    let img: HTMLImageElement | null = null;
    if (frown === true) {
      const f = document.createElement('span');
      f.className = 'sr-card-question';
      f.textContent = ':(';
      layer.append(f);
      return { layer, img };
    }
    if (symbolHtml !== undefined) {
      const wrap = document.createElement('div');
      wrap.className = 'settings-room-glyph';
      wrap.innerHTML = symbolHtml;
      layer.append(wrap);
      return { layer, img };
    }
    if (useEmpty) return { layer, img };
    if (artUrl !== null) {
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
    emptyCard = false,
    symbolHtml?: string,
    frown?: boolean,
  ): void => {
    if (faceEl === null) return;
    const noMotion = document.documentElement.classList.contains('no-motion');
    const existingLayers = Array.from(faceEl.querySelectorAll<HTMLDivElement>('.ar-face-layer'));
    if (!animate || noMotion || existingLayers.length === 0) {
      window.clearTimeout(artCleanTimer);
      artCleanTimer = 0;
      ++artSwapGen;
      const { layer } = makeFaceLayer(artUrl, initial, true, emptyCard, symbolHtml, frown);
      layer.classList.add('active', 'instant');
      faceEl.replaceChildren(layer);
      return;
    }
    const myGen = ++artSwapGen;
    const { layer, img } = makeFaceLayer(artUrl, initial, false, emptyCard, symbolHtml, frown);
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
          if (symbolHtml !== undefined || frown === true) {
            for (const old of existingLayers) old.classList.add('glyph-out');
          }
          window.clearTimeout(artCleanTimer);
          artCleanTimer = window.setTimeout(() => {
            artCleanTimer = 0;
            if (faceEl === null) return;
            const layers = Array.from(faceEl.querySelectorAll<HTMLDivElement>('.ar-face-layer'));
            let topmostActive = -1;
            for (let i = layers.length - 1; i >= 0; i -= 1) {
              if (layers[i]?.classList.contains('active')) {
                topmostActive = i;
                break;
              }
            }
            for (let i = 0; i < topmostActive; i += 1) {
              layers[i]?.remove();
            }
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

  const swapCaptionSlot = (
    slot: 'main' | 'sub',
    text: string,
    animate: boolean,
  ): void => {
    if (albumCaptionEl === null) return;
    const slotCls = slot === 'main' ? 'ar-caption-main' : 'ar-caption-sub';
    const noMotion = document.documentElement.classList.contains('no-motion');
    const existing = Array.from(albumCaptionEl.querySelectorAll<HTMLSpanElement>(`.ar-caption-line.${slotCls}`));
    if (!animate || noMotion || (existing.length === 0 && text === '')) {
      if (slot === 'main') {
        window.clearTimeout(captionMainCleanTimer);
        captionMainCleanTimer = 0;
        ++captionMainSwapGen;
      } else {
        window.clearTimeout(captionSubCleanTimer);
        captionSubCleanTimer = 0;
        ++captionSubSwapGen;
      }
      for (const old of existing) old.remove();
      if (text === '') return;
      const span = document.createElement('span');
      span.className = `ar-caption-line ${slotCls} active instant`;
      span.textContent = text;
      albumCaptionEl.append(span);
      return;
    }
    const myGen = slot === 'main' ? ++captionMainSwapGen : ++captionSubSwapGen;
    for (const prev of existing) {
      prev.classList.remove('active', 'instant');
      prev.classList.add('leaving');
    }
    const scheduleClean = (): void => {
      const clean = (): void => {
        if (slot === 'main') captionMainCleanTimer = 0;
        else captionSubCleanTimer = 0;
        if (albumCaptionEl === null) return;
        for (const old of Array.from(albumCaptionEl.querySelectorAll<HTMLSpanElement>(`.ar-caption-line.${slotCls}.leaving`))) {
          old.remove();
        }
      };
      if (slot === 'main') {
        window.clearTimeout(captionMainCleanTimer);
        captionMainCleanTimer = window.setTimeout(clean, 300);
      } else {
        window.clearTimeout(captionSubCleanTimer);
        captionSubCleanTimer = window.setTimeout(clean, 300);
      }
    };
    if (text === '') {
      scheduleClean();
      return;
    }
    const next = document.createElement('span');
    next.className = `ar-caption-line ${slotCls}`;
    next.textContent = text;
    albumCaptionEl.append(next);
    requestAnimationFrame(() => {
      if (myGen !== (slot === 'main' ? captionMainSwapGen : captionSubSwapGen)) return;
      requestAnimationFrame(() => {
        if (myGen !== (slot === 'main' ? captionMainSwapGen : captionSubSwapGen)) return;
        next.classList.add('active');
        scheduleClean();
      });
    });
  };

  const updateAlbumCaption = (
    label: string,
    sub: string,
    animate: boolean,
    mainChanged = true,
    subChanged = true,
  ): void => {
    if (albumCaptionEl === null) return;
    if (level2CaptionSwapTimer !== 0) {
      pendingLevel2Caption = { label, sub };
      return;
    }
    const noMotion = document.documentElement.classList.contains('no-motion');
    const hasAny = albumCaptionEl.childElementCount > 0;
    if (!animate || noMotion || !hasAny) {
      clearCaptionTimers();
      albumCaptionEl.replaceChildren();
      if (label !== '') {
        const main = document.createElement('span');
        main.className = 'ar-caption-line ar-caption-main active instant';
        main.textContent = label;
        albumCaptionEl.append(main);
      }
      if (sub !== '') {
        const subEl = document.createElement('span');
        subEl.className = 'ar-caption-line ar-caption-sub active instant';
        subEl.textContent = sub;
        albumCaptionEl.append(subEl);
      }
      return;
    }
    if (mainChanged) swapCaptionSlot('main', label, true);
    if (subChanged) swapCaptionSlot('sub', sub, true);
  };

  const renderVisuals = (
    app: TrackAppearance,
    opts: { pushTheme: boolean; animate: boolean; force?: boolean; skipFace?: boolean },
  ): void => {
    if (roomEl === null || faceEl === null) return;
    const changed = opts.force === true || app.sig !== activeVisualSig;
    if (!changed) return;
    const artChanged =
      opts.force === true ||
      app.artUrl !== activeArtUrl ||
      app.initial !== activeInitial ||
      app.symbolHtml !== activeSymbolHtml ||
      (app.frown === true) !== activeFrown;
    const captionSub = app.captionSub ?? '';
    const mainChanged = opts.force === true || app.albumLabel !== activeAlbumLabel;
    const subChanged = opts.force === true || captionSub !== activeCaptionSub;
    const labelChanged = mainChanged || subChanged;
    activeVisualSig = app.sig;
    activeArtUrl = app.artUrl;
    activeInitial = app.initial;
    activeSymbolHtml = app.symbolHtml;
    activeFrown = app.frown === true;
    activeAlbumLabel = app.albumLabel;
    activeCaptionSub = captionSub;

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
    const isEmptyCard = config.allowEmpty === true && railCount() === 0;
    if (artChanged && opts.skipFace !== true) {
      updateFaceVisual(app.artUrl, app.initial, opts.animate, isEmptyCard, app.symbolHtml, app.frown);
    }
    if (labelChanged) updateAlbumCaption(app.albumLabel, captionSub, opts.animate, mainChanged, subChanged);
  };

  const scheduleDisplayVisuals = (immediate: boolean, animate = true): void => {
    clearVisualSettle();
    const apply = (): void => {
      visualSettleTimer = 0;
      if (!opened || closing) return;
      const track = currentDisplayTrack();
      renderVisuals(appearanceForTrack(track), { pushTheme: true, animate });
    };
    if (immediate) apply();
    else visualSettleTimer = window.setTimeout(apply, SWAP_SETTLE_MS);
  };

  const railCount = (): number => activeTracks().length;

  const railMid = (idx: number): number => idx * rowH + rowH / 2;

  const minPos = (): number => (railCount() > 0 ? railMid(0) : 0);

  const maxPos = (): number => (railCount() > 0 ? railMid(railCount() - 1) : 0);

  const measureListGeometry = (): void => {
    if (songViewportEl === null || songListEl === null) return;
    const h = songViewportEl.clientHeight;
    if (h <= 0) return;
    vpHeight = h;
    // the true fractional height — offsetHeight rounds, and a sub-pixel lie
    // per row compounds into visible drift a few hundred rows deep
    const first = activeRows[0]?.el;
    const rect = first !== undefined ? first.getBoundingClientRect() : null;
    rowH = rect !== null && rect.height > 0 ? rect.height : ROW_H_FALLBACK;
    listTotalH = railCount() * rowH;
  };

  const nearestIndexForPos = (pos: number): number => {
    const n = railCount();
    if (n === 0 || rowH <= 0) return 0;
    return Math.max(0, Math.min(n - 1, Math.round((pos - rowH / 2) / rowH)));
  };

  const makeRowSlot = (): RowSlot => {
    const row = document.createElement('div');
    row.className = 'artist-song-row';
    row.setAttribute('role', 'button');

    const playGlyph = document.createElement('span');
    playGlyph.className = 'ar-row-play';
    playGlyph.setAttribute('aria-hidden', 'true');
    playGlyph.innerHTML = ICON_PLAY_SM;

    const main = document.createElement('div');
    main.className = 'ar-row-main';
    const titleEl = document.createElement('span');
    titleEl.className = 'ar-row-title';
    let artistEl: HTMLSpanElement | null = null;
    let progressWrapEl: HTMLSpanElement | null = null;
    let progressFillEl: HTMLSpanElement | null = null;
    const inlineEl = document.createElement('div');
    inlineEl.className = 'ar-row-inline';
    if (config.showArtistSubtitle === true) {
      const textWrap = document.createElement('div');
      textWrap.className = 'ar-row-text';
      artistEl = document.createElement('span');
      artistEl.className = 'ar-row-artist';
      if (config.rowProgress !== undefined) {
        const subLine = document.createElement('div');
        subLine.className = 'ar-row-sub-line';
        progressWrapEl = document.createElement('span');
        progressWrapEl.className = 'ar-row-scan-bar';
        progressWrapEl.hidden = true;
        progressFillEl = document.createElement('span');
        progressFillEl.className = 'ar-row-scan-fill';
        progressWrapEl.append(progressFillEl);
        subLine.append(progressWrapEl, artistEl);
        textWrap.append(titleEl, subLine);
      } else {
        textWrap.append(titleEl, artistEl);
      }
      main.append(textWrap, inlineEl);
    } else {
      main.append(titleEl, inlineEl);
    }

    const sideEl = document.createElement('div');
    sideEl.className = 'ar-row-side';
    sideEl.hidden = true;

    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'ar-row-more';
    moreBtn.setAttribute('aria-label', 'Song options');
    moreBtn.innerHTML = ICON_DOTS_V;

    row.append(playGlyph, main, sideEl, moreBtn);
    const slot: RowSlot = {
      el: row,
      titleEl,
      artistEl,
      progressWrapEl,
      progressFillEl,
      inlineEl,
      sideEl,
      sideSig: '',
      moreBtn,
      index: -1,
      trackId: '',
    };
    slotByEl.set(row, slot);
    return slot;
  };

  const applyDragShiftToSlot = (slot: RowSlot): void => {
    if (!dragging) return;
    if (slot.index === dragFromIdx) {
      slot.el.classList.add('ar-dragging');
      slot.el.classList.remove('ar-shift');
      slot.el.style.transform = '';
      return;
    }
    slot.el.classList.remove('ar-dragging');
    slot.el.classList.add('ar-shift');
    if (dragDropIdx > dragFromIdx && slot.index > dragFromIdx && slot.index <= dragDropIdx) {
      slot.el.style.transform = `translate3d(0, ${-rowH}px, 0)`;
    } else if (dragDropIdx < dragFromIdx && slot.index >= dragDropIdx && slot.index < dragFromIdx) {
      slot.el.style.transform = `translate3d(0, ${rowH}px, 0)`;
    } else {
      slot.el.style.transform = '';
    }
  };

  const updateAllDragShifts = (): void => {
    for (const slot of activeRows) applyDragShiftToSlot(slot);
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
      syncCenterFromPos();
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
    songListEl?.classList.remove('ar-dragging-list');
    for (const slot of activeRows) {
      slot.el.classList.remove('ar-dragging', 'ar-shift');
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
    const slot = activeRows[dragFromIdx - windowStart] ?? null;
    const track = activeTracks()[dragFromIdx];
    if (slot === null || track === undefined) {
      cleanupDrag();
      return;
    }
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
    const isPlaying = player.currentTrack?.id === track.id;
    ghost.className = isPlaying ? 'ar-drag-ghost playing' : 'ar-drag-ghost';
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
    if (config.showArtistSubtitle === true) {
      const textWrap = document.createElement('div');
      textWrap.className = 'ar-row-text';
      const artist = document.createElement('span');
      artist.className = 'ar-row-artist';
      artist.textContent = primaryOf(track) ?? '';
      textWrap.append(title, artist);
      main.append(textWrap);
    } else {
      main.append(title);
    }
    ghost.append(playGlyph, main);
    roomEl?.append(ghost);
    dragGhostEl = ghost;
    positionDragGhost(clientY);

    songListEl?.classList.add('ar-dragging-list');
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
    const list = activeTracks();
    const moved = list.splice(from, 1)[0];
    if (moved !== undefined) list.splice(drop, 0, moved);
    config.onReorder?.(from, drop);
    centerIdx = clamp(drop, 0, Math.max(0, railCount() - 1));
    refreshSlotsInPlace();
    startCurveToIndex(centerIdx, TAP_GLIDE_MS, 0);
    scheduleDisplayVisuals(true, true);
  };

  const bindSlot = (slot: RowSlot, track: IndexedTrack, idx: number, playingId: string | null): void => {
    if (openMenuRow === slot.el) closeInlineMenu(true);
    if (slot.index !== idx) {
      slot.index = idx;
      slot.el.dataset.index = String(idx);
    }
    if (slot.trackId !== track.id) {
      slot.trackId = track.id;
      slot.el.dataset.trackId = track.id;
    }
    if (slot.titleEl.textContent !== track.title) {
      slot.titleEl.textContent = track.title;
    }
    if (slot.artistEl !== null) {
      const artistName = primaryOf(track) ?? '';
      if (slot.artistEl.textContent !== artistName) {
        slot.artistEl.textContent = artistName;
      }
    }
    if (slot.progressWrapEl !== null && slot.progressFillEl !== null && config.rowProgress !== undefined) {
      const pct = config.rowProgress(track);
      if (pct === null) {
        slot.progressWrapEl.hidden = true;
      } else {
        slot.progressWrapEl.hidden = false;
        slot.progressFillEl.style.width = `${Math.round(Math.max(0, Math.min(1, pct)) * 100)}%`;
      }
    }
    const curPlaying = player.currentTrack;
    const isPlaying =
      config.suppressPlayingHighlight !== true &&
      curPlaying !== null &&
      (track.id === curPlaying.id || config.isRowPlaying?.(track, curPlaying) === true);
    slot.el.classList.toggle('playing', isPlaying);
    slot.moreBtn.hidden = config.hasRowMenu !== undefined && !config.hasRowMenu(track);
    if (config.rowAction !== undefined) {
      const act = config.rowAction(track);
      const nextSideSig = act === null ? '' : `${act.kind}\u0001${act.label}`;
      if (slot.sideSig !== nextSideSig) {
        slot.sideSig = nextSideSig;
        if (act === null) {
          slot.sideEl.hidden = true;
          slot.sideEl.textContent = '';
        } else if (act.kind === 'remove') {
          slot.sideEl.hidden = false;
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ar-row-remove-x';
          btn.setAttribute('aria-label', act.label);
          btn.innerHTML = ICON_CLOSE;
          slot.sideEl.replaceChildren(btn);
        } else {
          slot.sideEl.hidden = false;
          const badge = document.createElement('span');
          badge.className = 'ar-row-badge';
          badge.textContent = act.label;
          slot.sideEl.replaceChildren(badge);
        }
      }
    }
    if (dragging) applyDragShiftToSlot(slot);
    else {
      slot.el.classList.remove('ar-dragging', 'ar-shift');
      slot.el.style.transform = '';
    }
  };

  const refreshSlotsInPlace = (): void => {
    const total = railCount();
    syncEmptyState();
    if (total === 0) {
      resizeActiveRows(0);
      windowStart = 0;
      windowEnd = -1;
      centeredRowEl = null;
      hoveredRowEl = null;
      listTotalH = 0;
      centerIdx = 0;
      scrollPos = 0;
      syncListCount();
      syncActionGlow();
      return;
    }
    listTotalH = total * rowH;
    centerIdx = clamp(centerIdx, 0, total - 1);
    scrollPos = clamp(scrollPos, minPos(), maxPos());
    const list = activeTracks();
    const playingId = player.currentTrack?.id ?? null;
    const anchor = nearestIndexForPos(scrollPos);
    const desiredStart = Math.max(0, Math.min(anchor - WINDOW_HALF, Math.max(0, total - 1 - WINDOW_HALF * 2)));
    const desiredEnd = Math.min(total - 1, desiredStart + WINDOW_HALF * 2);
    const count = desiredEnd - desiredStart + 1;
    resizeActiveRows(count);
    for (let k = 0; k < count; k += 1) {
      const idx = desiredStart + k;
      const track = list[idx];
      const slot = activeRows[k];
      if (track === undefined || slot === undefined) break;
      bindSlot(slot, track, idx, playingId);
    }
    windowStart = desiredStart;
    windowEnd = desiredEnd;
    applyListTransform();
    syncCenteredRow();
    syncHoveredRow();
    syncListCount();
    syncActionGlow();
  };

  const resizeActiveRows = (count: number): void => {
    if (songListEl === null) return;
    while (activeRows.length > count) {
      const extra = activeRows.pop();
      if (extra !== undefined) {
        if (openMenuRow === extra.el) closeInlineMenu(true);
        extra.el.classList.remove('centered', 'hovered', 'playing', 'ar-dragging', 'ar-shift', 'ar-collapse');
        extra.el.style.transform = '';
        extra.el.remove();
        spareSlots.push(extra);
      }
    }
    if (activeRows.length < count) {
      const frag = document.createDocumentFragment();
      while (activeRows.length < count) {
        const slot = spareSlots.pop() ?? makeRowSlot();
        activeRows.push(slot);
        frag.append(slot.el);
      }
      songListEl.append(frag);
    }
  };

  const ensureWindow = (): void => {
    if (songListEl === null || rowH <= 0) return;
    const n = railCount();
    if (n === 0) return;
    const desiredStart = Math.max(0, Math.min(centerIdx - WINDOW_HALF, Math.max(0, n - 1 - WINDOW_HALF * 2)));
    const desiredEnd = Math.min(n - 1, desiredStart + WINDOW_HALF * 2);
    if (desiredStart === windowStart && desiredEnd === windowEnd) return;
    const list = activeTracks();
    const playingId = player.currentTrack?.id ?? null;
    const count = desiredEnd - desiredStart + 1;

    if (activeRows.length !== count || desiredStart > windowEnd || desiredEnd < windowStart) {
      resizeActiveRows(count);
      for (let k = 0; k < count; k += 1) {
        const idx = desiredStart + k;
        const track = list[idx];
        const slot = activeRows[k];
        if (track === undefined || slot === undefined) break;
        bindSlot(slot, track, idx, playingId);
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
        bindSlot(slot, track, idx, playingId);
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
        bindSlot(slot, track, idx, playingId);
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
    if (songListEl === null || songViewportEl === null || vpHeight <= 0) return;
    ensureWindow();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const railY = vpHeight / 2 - scrollPos;
    const y = Math.round((railY + windowStart * rowH) * dpr) / dpr;
    songListEl.style.transform = `translate3d(0, ${y}px, 0)`;
    const fadeTop = railY < -2;
    const fadeBottom = railY + listTotalH > vpHeight + 2;
    songViewportEl.classList.toggle('fade-top', fadeTop);
    songViewportEl.classList.toggle('fade-bottom', fadeBottom);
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

  const wakeAnim = (): void => {
    if (!opened || closing || animRaf !== 0) return;
    setListMoving(true);
    animLastTs = 0;
    animRaf = requestAnimationFrame(stepAnimFrame);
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

  const stepAnimFrame = (ts: number): void => {
    animRaf = 0;
    if (!opened || closing || railCount() === 0) {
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
        const landed = nearestIndexForPos(scrollPos);
        centerIdx = landed;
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
      if (gliding || velocity !== 0) animRaf = requestAnimationFrame(stepAnimFrame);
      else {
        const landed = nearestIndexForPos(scrollPos);
        centerIdx = landed;
        syncCenteredRow();
        syncListCount();
        setListMoving(false);
        scheduleDisplayVisuals(true, true);
        animLastTs = 0;
      }
      return;
    }

    setListMoving(false);
    animLastTs = 0;
  };

  const snapToRowImmediate = (idx: number): void => {
    stopMotion();
    if (railCount() === 0) return;
    const clamped = clamp(idx, 0, railCount() - 1);
    centerIdx = clamped;
    scrollPos = railMid(clamped);
    applyListTransform();
    syncCenteredRow();
    syncListCount();
  };

  const jumpToPlayingTrack = (): boolean => {
    if (!opened || closing || farewellActive) return false;
    const curId = player.currentTrack?.id ?? null;
    if (curId === null) return false;
    const list = activeTracks();
    const playingIdx = list.findIndex((t) => t.id === curId);
    if (playingIdx >= 0) {
      closeInlineMenu();
      hoverIdx = null;
      pointerArmed = false;
      lastPointerX = -1;
      lastPointerY = -1;
      syncHoveredRow();
      const carry = gliding ? currentGlideVelocity() : velocity;
      heldArrowDir = 0;
      holdFast = false;
      const travel = Math.abs(railMid(playingIdx) - scrollPos);
      const dur = clamp(240 + travel * 0.45, TAP_GLIDE_MS, JUMP_GLIDE_MS);
      startCurveToIndex(playingIdx, dur, carry);
      centerIdx = playingIdx;
      syncCenteredRow();
      syncListCount();
      scheduleDisplayVisuals(true, true);
      return true;
    }
    const homeKey = config.homeViewKey();
    if (homeKey !== null) {
      const homeAt = views.findIndex((v) => v.key === homeKey);
      const homeList = homeAt >= 0 ? views[homeAt]?.tracks : undefined;
      if (homeAt >= 0 && homeList !== undefined && homeList.some((t) => t.id === curId)) {
        closeInlineMenu();
        clearVisualSettle();
        stopMotion();
        viewIdx = homeAt;
        applyView(true, homeList.findIndex((t) => t.id === curId), true, false);
        return true;
      }
    }
    return false;
  };

  const followPlayingRow = (): void => {
    if (!opened || closing) return;
    const curId = player.currentTrack?.id ?? null;
    if (curId === null) return;
    const list = activeTracks();
    const idx = list.findIndex((t) => t.id === curId);
    // outside the visible list the view stays put — the follow never drags
    // the room across views (owner ruling: Most Played stays put otherwise)
    if (idx < 0 || idx === centerIdx) return;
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

  const clearHoverState = (restoreVisuals: boolean): void => {
    if (hoverIdx === null && hoveredRowEl === null) return;
    hoverIdx = null;
    syncHoveredRow();
    syncListCount();
    if (restoreVisuals && opened && !closing) {
      scheduleDisplayVisuals(false, true);
    }
  };

  const slotFromTarget = (target: EventTarget | null): RowSlot | null => {
    if (!(target instanceof Element)) return null;
    const row = target.closest<HTMLDivElement>('.artist-song-row');
    if (row === null) return null;
    return slotByEl.get(row) ?? null;
  };

  const trackForSlot = (slot: RowSlot): IndexedTrack | undefined => {
    const list = activeTracks();
    const direct = list[slot.index];
    if (direct !== undefined && direct.id === slot.trackId) return direct;
    return list.find((t) => t.id === slot.trackId);
  };

  const renderSongRows = (targetIdx = 0, snap = true, animateEmpty = false): void => {
    if (songListEl === null || songViewportEl === null) return;
    closeInlineMenu(true);
    stopMotion();
    hoverIdx = null;
    if (hoveredRowEl !== null) {
      hoveredRowEl.classList.remove('hovered');
      hoveredRowEl = null;
    }
    if (centeredRowEl !== null) {
      centeredRowEl.classList.remove('centered');
      centeredRowEl = null;
    }
    pointerArmed = false;
    songListEl.classList.remove('hovering');

    const list = activeTracks();
    const n = list.length;
    syncEmptyState(animateEmpty);
    centerIdx = n > 0 ? clamp(targetIdx, 0, n - 1) : 0;
    windowStart = n > 0 ? Math.max(0, Math.min(centerIdx - WINDOW_HALF, Math.max(0, n - 1 - WINDOW_HALF * 2))) : 0;
    windowEnd = n > 0 ? Math.min(n - 1, windowStart + WINDOW_HALF * 2) : -1;

    const count = n > 0 ? windowEnd - windowStart + 1 : 0;
    resizeActiveRows(count);
    const playingId = player.currentTrack?.id ?? null;
    for (let k = 0; k < count; k += 1) {
      const idx = windowStart + k;
      const track = list[idx];
      const slot = activeRows[k];
      if (track === undefined || slot === undefined) break;
      bindSlot(slot, track, idx, playingId);
      if (idx === centerIdx) {
        slot.el.classList.add('centered');
        centeredRowEl = slot.el;
      }
    }

    const positionNow = (): void => {
      measureListGeometry();
      if (n > 0) snapToRowImmediate(centerIdx);
      else syncListCount();
    };
    if (snap) {
      positionNow();
      requestAnimationFrame(positionNow);
    } else {
      measureListGeometry();
      syncCenteredRow();
      syncListCount();
    }
    syncActionGlow();
  };

  const applyView = (
    animate: boolean,
    targetIdx = 0,
    pushTheme = false,
    forceVisuals = false,
    skipFace = false,
  ): void => {
    settleEmptyView();
    const list = activeTracks();
    const clamped = list.length > 0 ? clamp(targetIdx, 0, list.length - 1) : 0;
    centerIdx = clamped;
    hoverIdx = null;
    syncHoveredRow();
    renderHeading();
    renderVisuals(appearanceForTrack(list[clamped]), {
      pushTheme,
      animate,
      force: forceVisuals,
      skipFace,
    });
    syncModeDots();
    const noMotion = document.documentElement.classList.contains('no-motion');
    if (!animate || noMotion || songViewportEl === null) {
      if (swapTimer !== 0) {
        window.clearTimeout(swapTimer);
        swapTimer = 0;
        ++swapGen;
      }
      if (songViewportEl !== null) {
        songViewportEl.style.transition = '';
        songViewportEl.style.opacity = '';
        songViewportEl.style.transform = '';
      }
      renderSongRows(clamped);
      return;
    }
    if (swapTimer !== 0) {
      window.clearTimeout(swapTimer);
      swapTimer = 0;
    }
    const myGen = ++swapGen;
    const vpEl = songViewportEl;
    vpEl.style.transition = 'opacity 100ms ease, transform 120ms cubic-bezier(0.22, 1, 0.36, 1)';
    vpEl.style.opacity = '0';
    vpEl.style.transform = 'translate3d(12px, 0, 0)';
    swapTimer = window.setTimeout(() => {
      if (myGen !== swapGen) return;
      renderSongRows(clamped);
      vpEl.style.transition = 'none';
      vpEl.style.opacity = '0';
      vpEl.style.transform = 'translate3d(-12px, 0, 0)';
      void vpEl.offsetWidth;
      requestAnimationFrame(() => {
        if (myGen !== swapGen) return;
        vpEl.style.transition = 'opacity 200ms ease, transform 240ms cubic-bezier(0.22, 1, 0.36, 1)';
        vpEl.style.opacity = '1';
        vpEl.style.transform = 'translate3d(0, 0, 0)';
        swapTimer = window.setTimeout(() => {
          swapTimer = 0;
          if (myGen !== swapGen) return;
          vpEl.style.transition = '';
          vpEl.style.opacity = '';
          vpEl.style.transform = '';
        }, 260);
      });
    }, 105);
  };

  const setView = (key: string, animate = true): boolean => {
    if (!opened || closing) return false;
    const at = views.findIndex((v) => v.key === key);
    if (at < 0) return false;
    const view = views[at];
    if (view === undefined || view.locked === true) return false;
    if (viewIdx === at) return true;
    closeInlineMenu();
    clearVisualSettle();
    stopMotion();
    viewIdx = at;
    config.onViewChange?.(view.key);
    applyView(animate, config.viewLandingIndex(view.tracks), true, false);
    return true;
  };

  const stepView = (dir: 1 | -1): void => {
    if (!opened || closing) return;
    const candidates: number[] = [];
    for (let i = 0; i < views.length; i += 1) {
      const v = views[i];
      if (v !== undefined && !v.locked && v.tracks.length > 0) candidates.push(i);
    }
    if (candidates.length <= 1) return;
    const at = candidates.indexOf(viewIdx);
    const pick = candidates[(((at < 0 ? 0 : at) + dir) % candidates.length + candidates.length) % candidates.length];
    if (pick === undefined || pick === viewIdx) return;
    const view = views[pick];
    if (view === undefined) return;
    setView(view.key, true);
  };

  const stepSong = (dir: 1 | -1, repeat: boolean): void => {
    if (!opened || closing || dragging || farewellActive) return;
    const list = activeTracks();
    if (list.length === 0) return;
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
    const next = clamp(base + dir, 0, list.length - 1);
    centerIdx = next;
    syncCenteredRow();
    syncListCount();
    startCurveToIndex(next, TAP_GLIDE_MS, carry);
    if (!gliding) scheduleDisplayVisuals(true, true);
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
      const speed = dir * HOLD_SPEED_PX_PER_SEC;
      let targetIdx = nearestIndexForPos(scrollPos);
      const mid = railMid(targetIdx);
      if (dir > 0 && mid < scrollPos - 0.5 && targetIdx < railCount() - 1) targetIdx += 1;
      else if (dir < 0 && mid > scrollPos + 0.5 && targetIdx > 0) targetIdx -= 1;
      const travel = Math.abs(railMid(targetIdx) - scrollPos);
      const dur = clamp(((2 * travel) / Math.abs(speed)) * 1000, SETTLE_MIN_MS, 380);
      startCurveToIndex(targetIdx, dur, speed);
      centerIdx = targetIdx;
      syncCenteredRow();
      syncListCount();
      if (!gliding) {
        setListMoving(false);
        scheduleDisplayVisuals(true, true);
      }
    }
  };

  const closeDuration = (fast = false): number =>
    document.documentElement.classList.contains('no-motion') ? 0 : fast ? CLOSE_FAST_MS : CLOSE_MS;

  const body: RoomBody = {
    show(args: RoomEntrance): boolean {
      if (args.views.length === 0) return false;
      const total = args.views.reduce((acc, v) => acc + v.tracks.length, 0);
      if (total === 0 && config.allowEmpty !== true) return false;
      if (closeTimer !== 0) {
        window.clearTimeout(closeTimer);
        closeTimer = 0;
      }
      if (settleRoomTimer !== 0) {
        window.clearTimeout(settleRoomTimer);
        settleRoomTimer = 0;
      }
      if (level2ExitTimer !== 0) {
        window.clearTimeout(level2ExitTimer);
        level2ExitTimer = 0;
      }
      bufferedCloseAfterLevel2 = false;
      lastLevel2ExitAt = 0;
      cleanupDrag();
      clearVisualSettle();
      stopMotion();
      pendingCollapseTrackId = null;
      pendingCollapseIdx = -1;
      if (closingHiddenRow !== null) {
        clearMenuRow(closingHiddenRow);
        closingHiddenRow = null;
      }
      closeInlineMenu(true);
      const wasOpen = opened && !closing;
      closing = false;
      lastClickKey = '';
      suppressNextDblClick = false;
      views = args.views;
      const keyAt = views.findIndex((v) => v.key === args.viewKey);
      viewIdx = keyAt >= 0 ? keyAt : 0;
      settleEmptyView();
      const list = activeTracks();
      const startIdx = Math.max(0, Math.min(args.startIdx, Math.max(0, list.length - 1)));
      centerIdx = list.length > 0 ? startIdx : 0;
      const targetApp = appearanceForTrack(list[centerIdx]);
      const noMotion = document.documentElement.classList.contains('no-motion');
      const entrance = args.entranceFace ?? null;
      const seated = args.seatedFromRoom === true;
      const isEmptyCard = config.allowEmpty === true && list.length === 0;
      const crossfade =
        !seated &&
        args.crossfadeToViewFace === true &&
        !wasOpen &&
        !noMotion &&
        entrance !== null &&
        (isEmptyCard || entrance.artUrl !== targetApp.artUrl || entrance.initial !== targetApp.initial);
      opened = true;
      if (crossfade && entrance !== null) {
        updateFaceVisual(entrance.artUrl, entrance.initial, false, false);
      }
      applyView(false, centerIdx, false, true, crossfade);
      if (!seated) appBus.emit('summon-close', {});
      document.body.classList.add(config.bodyOpenClass);
      if (roomEl !== null) {
        roomEl.classList.remove('closing', 'no-return-card', 'fast-exit', 'handoff', 'handoff-chrome', 'handoff-return');
        roomEl.classList.toggle('seated-enter', seated);
        if (!wasOpen) {
          roomEl.classList.remove('open');
          roomEl.hidden = false;
          void roomEl.offsetWidth;
          measureListGeometry();
          if (list.length > 0) snapToRowImmediate(centerIdx);
          else syncListCount();
          roomEl.classList.add('open');
        }
      }
      if (noMotion || wasOpen) {
        document.body.classList.add('room-settled');
      } else {
        settleRoomTimer = window.setTimeout(() => {
          settleRoomTimer = 0;
          if (opened && !closing) document.body.classList.add('room-settled');
        }, 400);
      }
      if (crossfade) {
        requestAnimationFrame(() => {
          if (!opened || closing) return;
          updateFaceVisual(targetApp.artUrl, targetApp.initial, true, isEmptyCard);
        });
      }
      config.emitOpened();
      if (targetApp.palette !== null) uiTheme.pushSelection(targetApp.palette, targetApp.weights);
      return true;
    },
    primeEntrance(args): void {
      views = args.views;
      const keyAt = views.findIndex((v) => v.key === args.viewKey);
      viewIdx = keyAt >= 0 ? keyAt : 0;
      settleEmptyView();
      const list = activeTracks();
      centerIdx = list.length > 0 ? Math.max(0, Math.min(args.startIdx, list.length - 1)) : 0;
      renderHeading();
      renderVisuals(appearanceForTrack(list[centerIdx]), { pushTheme: false, animate: false, force: true });
    },
    close(): boolean {
      if (cancelDrag()) return true;
      closeCalls += 1;
      if (!opened || closing) return false;
      if (level2ExitTimer !== 0) {
        bufferedCloseAfterLevel2 = true;
        return true;
      }
      cleanupDrag();
      clearVisualSettle();
      stopMotion();
      pendingCollapseTrackId = null;
      pendingCollapseIdx = -1;
      if (openMenuRow !== null) {
        if (menuLeaveTimer !== 0) {
          window.clearTimeout(menuLeaveTimer);
          menuLeaveTimer = 0;
        }
        if (menuTeardownTimer !== 0) {
          window.clearTimeout(menuTeardownTimer);
          menuTeardownTimer = 0;
        }
        if (menuStepTimer !== 0) {
          window.clearTimeout(menuStepTimer);
          menuStepTimer = 0;
        }
        closingHiddenRow = openMenuRow;
        openMenuRow = null;
        menuFlashing = false;
        farewellActive = false;
        menuFadingOut = false;
        nameFieldExit = null;
        flushPendingFlash();
      } else {
        closeInlineMenu(true);
      }
      closing = true;
      const fastExit = consumeFastExit() || (lastLevel2ExitAt !== 0 && performance.now() - lastLevel2ExitAt < RAPID_EXIT_WINDOW_MS);
      lastLevel2ExitAt = 0;
      const shelfFace = config.returnFace();
      let returnLayer: HTMLDivElement | null = null;
      const wasEmptyCard = config.allowEmpty === true && railCount() === 0;
      if (shelfFace === null && roomEl !== null) {
        roomEl.classList.add('no-return-card');
      } else if (shelfFace !== null && roomEl !== null) {
        const shelfColors = deriveArtistRoom(shelfFace.palette ?? null, shelfFace.weights);
        roomEl.style.setProperty('--room-ring', shelfFace.ring ?? shelfColors.ring);
        roomEl.style.setProperty('--room-glow', shelfFace.glow ?? shelfColors.glow);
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
          (wasEmptyCard ||
            activeSymbolHtml !== undefined ||
            activeFrown ||
            activeArtUrl !== shelfFace.artUrl ||
            activeInitial !== shelfFace.initial)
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
      }
      document.body.classList.remove(config.bodyOpenClass);
      clearRoomSettled();
      config.emitClosing();
      if (roomEl !== null) {
        roomEl.classList.remove('seated-enter');
        if (returnLayer !== null) void roomEl.offsetWidth;
        roomEl.classList.remove('open');
        roomEl.classList.toggle('fast-exit', fastExit);
        roomEl.classList.add('closing');
        if (returnLayer !== null) returnLayer.classList.add('solid');
      }
      const finish = (): void => {
        closeTimer = 0;
        window.clearTimeout(artCleanTimer);
        artCleanTimer = 0;
        ++artSwapGen;
        if (closingHiddenRow !== null) {
          clearMenuRow(closingHiddenRow);
          closingHiddenRow = null;
        }
        faceEl?.replaceChildren();
        if (roomEl !== null) {
          roomEl.classList.remove('closing', 'open', 'handoff', 'handoff-chrome', 'handoff-return', 'no-return-card', 'fast-exit');
          roomEl.hidden = true;
        }
        opened = false;
        closing = false;
        lastClickKey = '';
        suppressNextDblClick = false;
        activeArtUrl = null;
        activeInitial = '';
        activeSymbolHtml = undefined;
        activeFrown = false;
        activeAlbumLabel = '';
        activeCaptionSub = '';
        activeVisualSig = '';
        clearCaptionTimers();
        views = [];
        viewIdx = 0;
        windowStart = 0;
        windowEnd = -1;
        if (centeredRowEl !== null) {
          centeredRowEl.classList.remove('centered');
          centeredRowEl = null;
        }
        if (hoveredRowEl !== null) {
          hoveredRowEl.classList.remove('hovered');
          hoveredRowEl = null;
        }
        listTotalH = 0;
        centerIdx = 0;
        hoverIdx = null;
        pointerArmed = false;
        clearRoomSettled();
        config.emitClosed();
      };
      const ms = closeDuration(fastExit);
      if (ms === 0) finish();
      else closeTimer = window.setTimeout(finish, ms);
      return true;
    },
    closeInstant(): void {
      if (!opened && !closing) return;
      if (closeTimer !== 0) {
        window.clearTimeout(closeTimer);
        closeTimer = 0;
      }
      if (settleRoomTimer !== 0) {
        window.clearTimeout(settleRoomTimer);
        settleRoomTimer = 0;
      }
      if (handoffReturnTimer !== 0) {
        window.clearTimeout(handoffReturnTimer);
        handoffReturnTimer = 0;
      }
      if (level2ExitTimer !== 0) {
        window.clearTimeout(level2ExitTimer);
        level2ExitTimer = 0;
      }
      if (level2CaptionSwapTimer !== 0) {
        window.clearTimeout(level2CaptionSwapTimer);
        level2CaptionSwapTimer = 0;
      }
      if (level2CaptionInTimer !== 0) {
        window.clearTimeout(level2CaptionInTimer);
        level2CaptionInTimer = 0;
      }
      bufferedCloseAfterLevel2 = false;
      lastLevel2ExitAt = 0;
      cleanupDrag();
      clearVisualSettle();
      stopMotion();
      pendingCollapseTrackId = null;
      pendingCollapseIdx = -1;
      closeInlineMenu(true);
      if (closingHiddenRow !== null) {
        clearMenuRow(closingHiddenRow);
        closingHiddenRow = null;
      }
      window.clearTimeout(artCleanTimer);
      artCleanTimer = 0;
      ++artSwapGen;
      faceEl?.replaceChildren();
      document.body.classList.remove(config.bodyOpenClass);
      if (roomEl !== null) {
        roomEl.classList.remove(
          'closing',
          'open',
          'level-2',
          'level-2-caption-out',
          'caption-right',
          'caption-left-return',
          'seated-enter',
          'handoff',
          'handoff-chrome',
          'handoff-return',
          'no-return-card',
          'fast-exit',
        );
        roomEl.hidden = true;
      }
      opened = false;
      closing = false;
      lastClickKey = '';
      suppressNextDblClick = false;
      activeArtUrl = null;
      activeInitial = '';
      activeSymbolHtml = undefined;
      activeFrown = false;
      activeAlbumLabel = '';
      activeCaptionSub = '';
      activeVisualSig = '';
      clearCaptionTimers();
      views = [];
      viewIdx = 0;
      windowStart = 0;
      windowEnd = -1;
      if (centeredRowEl !== null) {
        centeredRowEl.classList.remove('centered');
        centeredRowEl = null;
      }
      if (hoveredRowEl !== null) {
        hoveredRowEl.classList.remove('hovered');
        hoveredRowEl = null;
      }
      listTotalH = 0;
      centerIdx = 0;
      hoverIdx = null;
      pointerArmed = false;
      clearRoomSettled();
      config.emitClosed();
    },
    isOpen(): boolean {
      return opened;
    },
    isBusy(): boolean {
      return closing;
    },
    arrowStep(dir: 1 | -1, repeat = false): void {
      bufferedCloseAfterLevel2 = false;
      stepSong(dir, repeat);
    },
    arrowRelease(): void {
      releaseArrow();
    },
    stepView(dir: 1 | -1): void {
      bufferedCloseAfterLevel2 = false;
      stepView(dir);
    },
    activateCenter(): void {
      bufferedCloseAfterLevel2 = false;
      if (!opened || closing) return;
      const list = activeTracks();
      if (list.length === 0) return;
      const idx = clamp(centerIdx, 0, list.length - 1);
      const track = list[idx];
      if (track === undefined) return;
      if (config.onRowActivate !== undefined) {
        const slot = activeRows.find((s) => s.index === idx);
        if (slot !== undefined) {
          const handled = config.onRowActivate(track, slot.el, idx, {
            openMenu: () => openInlineMenu(slot.el, track, idx),
          });
          if (handled !== false) return;
        } else {
          return;
        }
      }
      if (player.currentTrack?.id === track.id) {
        if (player.playing) openNowPlaying();
        else player.play();
        return;
      }
      player.setContext(list, idx);
    },
    glideToTrack(id: string): boolean {
      if (!opened || closing) return false;
      let list = activeTracks();
      let idx = list.findIndex((t) => t.id === id);
      if (idx < 0) {
        const homeKey = config.homeViewKey();
        if (homeKey === null) return false;
        const homeAt = views.findIndex((v) => v.key === homeKey);
        if (homeAt < 0 || !views[homeAt]?.tracks.some((t) => t.id === id)) return false;
        viewIdx = homeAt;
        list = activeTracks();
        idx = list.findIndex((t) => t.id === id);
        if (idx < 0) return false;
        applyView(true, idx, true, false);
        return true;
      }
      hoverIdx = null;
      pointerArmed = false;
      lastPointerX = -1;
      lastPointerY = -1;
      syncHoveredRow();
      const carry = gliding ? currentGlideVelocity() : velocity;
      heldArrowDir = 0;
      holdFast = false;
      centerIdx = idx;
      syncCenteredRow();
      syncListCount();
      const travel = Math.abs(railMid(idx) - scrollPos);
      startCurveToIndex(idx, clamp(240 + travel * 0.45, TAP_GLIDE_MS, JUMP_GLIDE_MS), carry);
      scheduleDisplayVisuals(true, true);
      return true;
    },
    jumpToPlayingTrack(): boolean {
      return jumpToPlayingTrack();
    },
    playAll(): void {
      if (!opened || closing) return;
      const list = activeTracks();
      if (list.length === 0) return;
      player.setContext(list, 0);
    },
    shuffleAll(): void {
      if (!opened || closing) return;
      const list = activeTracks();
      if (list.length === 0) return;
      const cur = player.currentTrack;
      player.setContext(shuffledAvoidingHead(list, cur?.id ?? null), 0);
    },
    park(): void {
      cleanupDrag();
      closeInlineMenu(true);
      stopMotion();
    },
    unpark(): void {
      if (opened && !closing) {
        syncPlayingRow();
        syncActionGlow();
        syncListCount();
      }
    },
    setViews(next: RoomView[]): void {
      const cur = views[viewIdx]?.key;
      views = next;
      const at = cur !== undefined ? views.findIndex((v) => v.key === cur) : -1;
      viewIdx = at >= 0 ? at : 0;
      syncModeDots();
    },
    refreshKeepingId(): void {
      const collapseId = pendingCollapseTrackId;
      const removedIdx = pendingCollapseIdx;
      pendingCollapseTrackId = null;
      pendingCollapseIdx = -1;
      const list = activeTracks();
      const noMotion = document.documentElement.classList.contains('no-motion');
      if (
        collapseId !== null &&
        removedIdx >= 0 &&
        !list.some((t) => t.id === collapseId) &&
        !noMotion &&
        songListEl !== null &&
        vpHeight > 0
      ) {
        if (list.length === 0) {
          closeInlineMenu(true);
          settleEmptyView();
          centerIdx = 0;
          hoverIdx = null;
          syncHoveredRow();
          renderHeading();
          renderVisuals(appearanceForTrack(undefined), {
            pushTheme: true,
            animate: true,
          });
          syncModeDots();
          renderSongRows(0, true, true);
          return;
        }
        const wasBottom = removedIdx >= list.length;
        const aboveCenter = removedIdx < centerIdx;
        const nextIdx = aboveCenter ? clamp(centerIdx - 1, 0, list.length - 1) : clamp(centerIdx, 0, list.length - 1);
        const oldScrollPos = scrollPos;
        closeInlineMenu(true);
        settleEmptyView();
        centerIdx = nextIdx;
        hoverIdx = null;
        syncHoveredRow();
        renderHeading();
        renderVisuals(appearanceForTrack(list[nextIdx]), {
          pushTheme: true,
          animate: true,
        });
        syncModeDots();
        if (wasBottom) {
          renderSongRows(nextIdx, false);
          scrollPos = oldScrollPos;
          applyListTransform();
          startCurveToIndex(nextIdx, TAP_GLIDE_MS, 0);
          return;
        }
        const removedWasCentered = !aboveCenter && removedIdx === centerIdx;
        renderSongRows(nextIdx, false);
        scrollPos = clamp(aboveCenter ? oldScrollPos - rowH : oldScrollPos, minPos(), maxPos());
        applyListTransform();
        const shifted: RowSlot[] = [];
        let incomingCenterEl: HTMLDivElement | null = null;
        for (const slot of activeRows) {
          if (aboveCenter ? slot.index < removedIdx : slot.index >= removedIdx) {
            slot.el.classList.remove('ar-shift', 'ar-collapse');
            slot.el.style.transform = `translate3d(0, ${aboveCenter ? -rowH : rowH}px, 0)`;
            if (removedWasCentered && slot.index === nextIdx) {
              slot.el.classList.remove('centered');
              incomingCenterEl = slot.el;
            }
            shifted.push(slot);
          }
        }
        if (shifted.length > 0) {
          void songListEl.offsetHeight;
          for (const slot of shifted) {
            slot.el.classList.add('ar-collapse');
            slot.el.style.transform = '';
          }
          if (incomingCenterEl !== null) incomingCenterEl.classList.add('centered');
          collapseShiftTimer = window.setTimeout(() => {
            collapseShiftTimer = 0;
            for (const slot of shifted) {
              slot.el.classList.remove('ar-collapse');
            }
          }, COLLAPSE_SHIFT_MS);
        }
        return;
      }
      const prevId = list[centerIdx]?.id;
      const keepIdx = prevId !== undefined ? list.findIndex((t) => t.id === prevId) : -1;
      applyView(false, keepIdx >= 0 ? keepIdx : 0, false, false);
    },
    refreshInPlace(nextViews: RoomView[], targetIdx?: number): void {
      views = nextViews;
      const list = activeTracks();
      const hadRows = activeRows.length > 0;
      const nextIdx =
        targetIdx !== undefined
          ? clamp(targetIdx, 0, Math.max(0, list.length - 1))
          : clamp(centerIdx, 0, Math.max(0, list.length - 1));
      centerIdx = nextIdx;
      hoverIdx = null;
      renderHeading();
      if (!hadRows && list.length > 0) {
        renderSongRows(nextIdx);
      } else {
        refreshSlotsInPlace();
        if (list.length > 0) snapToRowImmediate(centerIdx);
      }
      renderVisuals(appearanceForTrack(list[centerIdx]), { pushTheme: true, animate: true, force: list.length === 0 });
    },
    updateHeading(): void {
      renderHeading();
    },
    forceView(key: string, idx: number): void {
      const at = views.findIndex((v) => v.key === key);
      if (at < 0) return;
      viewIdx = at;
      applyView(false, idx, true, false);
    },
    rerenderCentered(): void {
      const list = activeTracks();
      if (list.length === 0) return;
      const clamped = clamp(centerIdx, 0, list.length - 1);
      renderSongRows(clamped);
      scheduleDisplayVisuals(true, true);
    },
    activeViewKey(): string | null {
      return opened ? views[viewIdx]?.key ?? null : null;
    },
    activeFace(): { artUrl: string | null; initial: string } {
      return { artUrl: activeArtUrl, initial: activeInitial };
    },
    setHandoff(on: boolean): void {
      if (handoffReturnTimer !== 0) {
        window.clearTimeout(handoffReturnTimer);
        handoffReturnTimer = 0;
      }
      if (on) {
        if (level2ExitTimer !== 0) {
          window.clearTimeout(level2ExitTimer);
          level2ExitTimer = 0;
        }
        bufferedCloseAfterLevel2 = false;
        cleanupDrag();
        closeInlineMenu(true);
        clearVisualSettle();
        stopMotion();
        roomEl?.classList.remove('handoff-return');
        roomEl?.classList.add('handoff', 'handoff-chrome');
        return;
      }
      const wasChromeHidden = roomEl?.classList.contains('handoff-chrome') ?? false;
      roomEl?.classList.remove('handoff', 'handoff-chrome');
      if (wasChromeHidden && roomEl !== null) {
        roomEl.classList.add('handoff-return');
        handoffReturnTimer = window.setTimeout(() => {
          handoffReturnTimer = 0;
          roomEl?.classList.remove('handoff-return');
        }, 260);
      }
    },
    revealFromHandoff(): void {
      if (!opened || closing || roomEl === null) return;
      if (handoffReturnTimer !== 0) {
        window.clearTimeout(handoffReturnTimer);
        handoffReturnTimer = 0;
      }
      roomEl.classList.add('handoff-return');
      roomEl.classList.remove('handoff-chrome');
      handoffReturnTimer = window.setTimeout(() => {
        handoffReturnTimer = 0;
        roomEl?.classList.remove('handoff-return');
      }, 260);
    },
    setLevel2(on: boolean): void {
      if (roomEl === null) return;
      if (level2CaptionSwapTimer !== 0) {
        window.clearTimeout(level2CaptionSwapTimer);
        level2CaptionSwapTimer = 0;
      }
      if (level2CaptionInTimer !== 0) {
        window.clearTimeout(level2CaptionInTimer);
        level2CaptionInTimer = 0;
      }
      if (level2ExitTimer !== 0) {
        window.clearTimeout(level2ExitTimer);
        level2ExitTimer = 0;
      }
      bufferedCloseAfterLevel2 = false;
      pendingLevel2Caption = null;
      const was = roomEl.classList.contains('level-2');
      const noMotion = document.documentElement.classList.contains('no-motion');
      if (was && !on && roomEl.classList.contains('open')) {
        lastLevel2ExitAt = performance.now();
        if (!noMotion) {
          level2ExitTimer = window.setTimeout(() => {
            level2ExitTimer = 0;
            if (!bufferedCloseAfterLevel2 || !opened || closing) {
              bufferedCloseAfterLevel2 = false;
              return;
            }
            bufferedCloseAfterLevel2 = false;
            armFastExit();
            body.close();
          }, LEVEL2_EXIT_MS);
        }
      } else if (on) {
        lastLevel2ExitAt = 0;
      }
      if (was === on || !roomEl.classList.contains('open') || noMotion) {
        roomEl.classList.remove('level-2-caption-out', 'caption-left-return');
        roomEl.classList.toggle('level-2', on);
        roomEl.classList.toggle('caption-right', on);
        return;
      }
      // Beat 1: dissolve caption out in place while card slides immediately
      roomEl.classList.add('level-2-caption-out');
      roomEl.classList.toggle('level-2', on);
      // Beat 2: once caption is invisible, snap its side and swap deferred text
      level2CaptionSwapTimer = window.setTimeout(() => {
        level2CaptionSwapTimer = 0;
        if (roomEl === null) return;
        roomEl.classList.toggle('caption-right', on);
        roomEl.classList.toggle('caption-left-return', !on);
        if (pendingLevel2Caption !== null) {
          const next = pendingLevel2Caption;
          pendingLevel2Caption = null;
          updateAlbumCaption(next.label, next.sub, false);
        }
      }, 130);
      // Beat 3: once card has landed, fade caption back in on the new side
      level2CaptionInTimer = window.setTimeout(() => {
        level2CaptionInTimer = 0;
        roomEl?.classList.remove('level-2-caption-out');
      }, 320);
    },
    setDotsHidden(hidden: boolean): void {
      if (modeDotsEl === null) return;
      modeDotsEl.hidden = hidden;
      if (!hidden) syncModeDots();
    },
    setSingleHeading(single: boolean): void {
      singleHeadingOverride = single;
      renderHeading();
    },
    setActionsHidden(hidden: boolean): void {
      headerEl?.classList.toggle('count-only', hidden);
    },
    setEmptyText(title: string): void {
      const el = emptyStateEl?.querySelector<HTMLElement>('.ar-empty-title');
      if (el !== null && el !== undefined) el.textContent = title;
    },
    probe: {
      isOpen: () => opened,
      closing: () => closing,
      phase: () => (closing ? 'closing' : opened ? 'open' : 'closed'),
      centerIndex: () => centerIdx,
      hoverIndex: () => hoverIdx,
      counterText: () => listCountEl?.textContent ?? '',
      viewKey: () => (opened ? views[viewIdx]?.key ?? null : null),
      setView: (key: string) => setView(key, true),
      stepView: (dir: 1 | -1) => stepView(dir),
      titles: () => activeTracks().map((t) => t.title),
      ids: () => activeTracks().map((t) => t.id),
      cardRect: () => cardEl?.getBoundingClientRect() ?? null,
      captionRect: () => albumCaptionEl?.getBoundingClientRect() ?? null,
      headingText: () =>
        config.singleHeading === true
          ? headViewEl?.textContent ?? ''
          : `${headArtistEl?.textContent ?? ''} — ${headViewEl?.textContent ?? ''}`,
      albumLabel: () => activeAlbumLabel,
      jumpToPlaying: () => jumpToPlayingTrack(),
    },
  };

  function initRoomDom(): void {
    if (roomEl !== null) return;
    const root = document.createElement('div');
    root.id = config.rootId;
    root.className = config.rootExtraClass === undefined ? 'artist-room' : `artist-room ${config.rootExtraClass}`;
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
    const headArtist = document.createElement('span');
    headArtist.className = 'ar-head-artist';
    const headDash = document.createElement('span');
    headDash.className = 'ar-head-dash';
    headDash.textContent = ' — ';
    const headView = document.createElement('span');
    headView.className = 'ar-head-view';
    heading.append(headArtist, headDash, headView);

    const actions = document.createElement('div');
    actions.className = 'artist-room-actions';
    headerEl = header;
    if (config.hideActions === true) header.classList.add('count-only');

    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'ar-action-btn';
    playBtn.dataset.action = 'play';
    const playIcon = document.createElement('span');
    playIcon.className = 'ar-action-icon';
    playIcon.innerHTML = ICON_PLAY;
    const playLabel = document.createElement('span');
    playLabel.className = 'ar-action-label';
    playLabel.textContent = 'Play';
    playBtn.append(playIcon, playLabel);
    playBtn.addEventListener('click', () => {
      playBtn.blur();
      body.playAll();
    });

    const listCount = document.createElement('span');
    listCount.className = 'ar-list-count mono';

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
    shuffleBtn.addEventListener('click', () => {
      shuffleBtn.blur();
      body.shuffleAll();
    });

    actions.append(playBtn, listCount, shuffleBtn);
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
    const songList = document.createElement('div');
    songList.className = 'artist-song-list';
    let emptyState: HTMLDivElement | null = null;
    if (config.allowEmpty === true) {
      emptyState = document.createElement('div');
      emptyState.className = 'ar-empty-state';
      emptyState.hidden = true;
      const emptyTitle = document.createElement('div');
      emptyTitle.className = 'ar-empty-title';
      emptyTitle.textContent = config.emptyTitle ?? 'No songs yet';
      const emptySub = document.createElement('div');
      emptySub.className = 'ar-empty-sub';
      emptySub.textContent = config.emptySub ?? 'Right-click any song to add it';
      emptyState.append(emptyTitle, emptySub);
    }

    root.addEventListener(
      'wheel',
      (e) => {
        if (!opened || closing || dragging || farewellActive) return;
        if (openMenuRow !== null && e.target instanceof Node && openMenuRow.contains(e.target)) {
          const strip = openMenuRow.querySelector<HTMLDivElement>('.ar-inline-pl-strip');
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

    songList.addEventListener('pointerover', (e) => {
      const slot = slotFromTarget(e.target);
      if (slot === null) return;
      if (e.relatedTarget instanceof Element && slot.el.contains(e.relatedTarget)) return;
      if (openMenuRow === slot.el) {
        if (menuLeaveTimer !== 0) {
          window.clearTimeout(menuLeaveTimer);
          menuLeaveTimer = 0;
        }
        if (menuFadingOut && !gliding && velocity === 0 && !holdFast) reviveInlineMenu(slot.el);
      }
      if (!opened || closing || dragging || openMenuRow !== null || !pointerArmed) return;
      if (hoverIdx !== slot.index) {
        hoverIdx = slot.index;
        syncHoveredRow();
        syncListCount();
        scheduleDisplayVisuals(false, true);
      }
    });

    songList.addEventListener('pointermove', (e) => {
      const slot = slotFromTarget(e.target);
      if (slot === null) return;
      if (!opened || closing || dragging || openMenuRow !== null) return;
      if (!pointerArmed) {
        if (lastPointerX < 0) {
          lastPointerX = e.clientX;
          lastPointerY = e.clientY;
          return;
        }
        if (Math.hypot(e.clientX - lastPointerX, e.clientY - lastPointerY) < 3) return;
        pointerArmed = true;
      }
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
      if (hoverIdx !== slot.index) {
        hoverIdx = slot.index;
        syncHoveredRow();
        syncListCount();
        scheduleDisplayVisuals(false, true);
      }
    });

    songList.addEventListener('pointerout', (e) => {
      const slot = slotFromTarget(e.target);
      if (slot === null) return;
      if (e.relatedTarget instanceof Element && slot.el.contains(e.relatedTarget)) return;
      if (hoverIdx === slot.index && openMenuRow === null) {
        const nextEl = e.relatedTarget instanceof Element ? e.relatedTarget.closest('.artist-song-row') : null;
        if (nextEl === null) clearHoverState(true);
      }
      if (openMenuRow !== slot.el || menuFlashing || nameFieldExit !== null) return;
      if (menuLeaveTimer !== 0) window.clearTimeout(menuLeaveTimer);
      menuLeaveTimer = window.setTimeout(() => {
        menuLeaveTimer = 0;
        if (openMenuRow === slot.el && !menuFlashing) closeInlineMenu();
      }, MENU_GRACE_MS);
    });

    songList.addEventListener('click', (e) => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      const slot = slotFromTarget(e.target);
      if (slot === null) return;
      if (e.target instanceof Element && e.target.closest('.ar-row-remove-x') !== null) {
        e.stopPropagation();
        const track = trackForSlot(slot);
        if (track !== undefined) {
          const act = config.rowAction?.(track);
          if (act?.kind === 'remove') act.onClick?.();
        }
        return;
      }
      if (e.target instanceof Element && e.target.closest('.ar-row-more') !== null) {
        e.stopPropagation();
        slot.moreBtn.blur();
        const track = trackForSlot(slot);
        if (track !== undefined) openInlineMenu(slot.el, track, slot.index);
        return;
      }
      if (slot.el.classList.contains('menu-open') || farewellActive) return;
      closeInlineMenu();
      const track = trackForSlot(slot);
      if (track === undefined) return;
      const tracks = activeTracks();
      const at = tracks.findIndex((t) => t.id === track.id);
      if (at < 0) return;
      const clickKey = `${at}:${track.id}`;
      if (e.detail === 2 && clickKey === lastClickKey) {
        suppressNextDblClick = false;
        return;
      }
      suppressNextDblClick = e.detail >= 2;
      lastClickKey = clickKey;
      const carry = gliding ? currentGlideVelocity() : velocity;
      heldArrowDir = 0;
      holdFast = false;
      hoverIdx = null;
      pointerArmed = false;
      lastPointerX = -1;
      lastPointerY = -1;
      syncHoveredRow();
      centerIdx = at;
      syncCenteredRow();
      syncListCount();
      startCurveToIndex(at, TAP_GLIDE_MS, carry);
      scheduleDisplayVisuals(true, true);
      if (config.onRowActivate !== undefined) {
        const handled = config.onRowActivate(track, slot.el, at, {
          openMenu: () => openInlineMenu(slot.el, track, at),
        });
        if (handled !== false) return;
      }
      if (player.currentTrack?.id === track.id) {
        if (player.playing) {
          openNowPlaying();
        } else {
          player.play();
        }
        return;
      }
      player.setContext(tracks, at);
    });

    songList.addEventListener('dblclick', (e) => {
      if (config.noDblClick === true) return;
      const slot = slotFromTarget(e.target);
      if (slot === null) return;
      if (e.target instanceof Element && e.target.closest('.ar-row-remove-x') !== null) {
        e.stopPropagation();
        const track = trackForSlot(slot);
        if (track !== undefined) {
          const act = config.rowAction?.(track);
          if (act?.kind === 'remove') act.onClick?.();
        }
        return;
      }
      if (e.target instanceof Element && e.target.closest('.ar-row-more') !== null) {
        e.stopPropagation();
        return;
      }
      e.stopPropagation();
      if (slot.el.classList.contains('menu-open') || farewellActive) return;
      closeInlineMenu();
      const track = trackForSlot(slot);
      if (track !== undefined && config.noDblClickFor?.(track) === true) return;
      if (track !== undefined) {
        const tracks = activeTracks();
        const at = tracks.findIndex((t) => t.id === track.id);
        const clickKey = at >= 0 ? `${at}:${track.id}` : '';
        if (suppressNextDblClick || (lastClickKey !== '' && clickKey !== lastClickKey)) {
          suppressNextDblClick = false;
          return;
        }
        suppressNextDblClick = false;
        lastClickKey = '';
        if (at >= 0) {
          centerIdx = at;
          syncCenteredRow();
          syncListCount();
          scheduleDisplayVisuals(true, false);
          if (player.currentTrack?.id !== track.id) {
            player.setContext(tracks, at);
          } else if (!player.playing) {
            player.play();
          }
        }
      }
      openNowPlaying();
    });

    songList.addEventListener('contextmenu', (e) => {
      const slot = slotFromTarget(e.target);
      if (slot === null) return;
      const track = trackForSlot(slot);
      if (track === undefined) return;
      if (config.hasRowMenu !== undefined && !config.hasRowMenu(track)) return;
      e.preventDefault();
      e.stopPropagation();
      openInlineMenu(slot.el, track, slot.index);
    });

    if (config.onReorder !== undefined) {
      songList.addEventListener('pointerdown', (e) => {
        if (!opened || closing || e.button !== 0 || railCount() < 2) return;
        const target = e.target instanceof Element ? e.target : null;
        if (target === null) return;
        if (target.closest('.ar-row-more, .ar-row-inline') !== null) return;
        const slot = slotFromTarget(target);
        if (slot === null || slot.el.classList.contains('menu-open')) return;
        dragPending = true;
        dragging = false;
        dragPointerId = e.pointerId;
        dragStartX = e.clientX;
        dragStartY = e.clientY;
        dragFromIdx = slot.index;
        dragDropIdx = slot.index;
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
    }

    songList.addEventListener('pointerleave', () => {
      if (dragging) return;
      clearHoverState(true);
    });

    window.addEventListener('blur', () => {
      releaseArrow();
      cancelDrag();
    });

    window.addEventListener('resize', () => {
      if (!opened) return;
      measureListGeometry();
      if (railCount() > 0) snapToRowImmediate(centerIdx);
    });

    if (emptyState !== null) songViewport.append(songList, emptyState);
    else songViewport.append(songList);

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
      const playingIdx = findPlayingIdx();
      if (playingIdx >= 0) jumpToIndex(playingIdx);
    });

    listNav.append(firstNavBtn, currentNavBtn);
    rightStage.append(songViewport, listNav);

    const modeDots = document.createElement('div');
    modeDots.id = config.dotsId;
    modeDots.className = 'room-mode-dots';
    if (config.hideDots === true) modeDots.hidden = true;

    root.append(surface, header, card, albumCaption, rightStage, modeDots);
    document.body.append(root);

    roomEl = root;
    faceEl = face;
    cardEl = card;
    albumCaptionEl = albumCaption;
    headArtistEl = headArtist;
    headDashEl = headDash;
    headViewEl = headView;
    playBtnEl = playBtn;
    listCountEl = listCount;
    shuffleBtnEl = shuffleBtn;
    songViewportEl = songViewport;
    songListEl = songList;
    listNavEl = listNav;
    firstNavBtnEl = firstNavBtn;
    currentNavBtnEl = currentNavBtn;
    emptyStateEl = emptyState;
    modeDotsEl = modeDots;
  }

  function wireDots(): void {
    if (modeDotsEl === null || config.hideDots === true) return;
    rebuildDots(config.views());
    syncModeDots();
  }

  initRoomDom();
  wireDots();

  player.bus.on('trackChanged', () => {
    if (!opened) return;
    syncPlayingRow();
    syncActionGlow();
    followPlayingRow();
    syncListNav();
  });

  player.bus.on('queue', () => {
    if (!opened) return;
    syncActionGlow();
    syncListNav();
  });

  if (config.onPlayCounts !== undefined) {
    playCounts.onChange(() => {
      if (!opened) return;
      config.onPlayCounts?.();
    });
  }

  if (config.onLibraryChange !== undefined) {
    libraryStore.onChange(() => {
      if (!opened) return;
      const verdict = config.onLibraryChange?.();
      if (verdict === 'close') body.close();
      else if (verdict === 'refresh') body.refreshKeepingId();
    });
  }

  return body;
}
