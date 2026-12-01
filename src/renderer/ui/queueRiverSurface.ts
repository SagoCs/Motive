import { mediaUrl, player } from '../core/player';
import { appBus } from '../core/appBus';
import { deriveRowWash } from '../core/palette';
import { seatBetweenInstruments, thumbOf } from '../core/dom';
import { createRiverV2 } from './riverV2';
import { buildVoidDust } from './starfield';
import { openNowPlaying } from './overlay';
import { openSongMenu } from './songMenu';
import type { RiverV2Entry, RiverV2Region } from './riverV2';
import type { IndexedTrack } from '../../shared/types';

const BEZEL_H = 52;
const TIMELINE_H = 62;
const WORLD_MS = 800;
const CLEAR_IDLE = 'Clear queue';
const CLEAR_ARMED = 'Confirm?';

let river: ReturnType<typeof createRiverV2> | null = null;
let floor: HTMLDivElement | null = null;
let titleEl: HTMLDivElement | null = null;
let clearEl: HTMLDivElement | null = null;
let noteEl: HTMLDivElement | null = null;
let opened = false;
let closing = false;
let closeTimer = 0;
let clearArmed = false;
let lastAnchor = 0;

const displayEntries = (): RiverV2Entry[] =>
  player.queueTracks.map((track, i) => entryOf(track, i < player.queuePosition));

const entryOf = (track: IndexedTrack, played: boolean): RiverV2Entry => {
  const album = track.album !== null && track.album.trim() !== '' ? track.album : '';
  const meta: string[] = [];
  if (track.artist !== null && track.artist.trim() !== '') meta.push(track.artist);
  if (album !== '') meta.push(album);
  return {
    id: track.id,
    title: track.title,
    meta,
    art: track.artFile !== null ? mediaUrl(track.artFile) : null,
    artThumb: track.artFile !== null ? mediaUrl(thumbOf(track.artFile)) : null,
    tone: deriveRowWash(track.palette, track.paletteWeights),
    ghost: played,
  };
};

const anchorIndex = (): number => {
  const len = player.queueTracks.length;
  if (len === 0) return 0;
  return Math.min(Math.max(player.queuePosition, 0), len - 1);
};

const glideToCard = (index: number): void => {
  if (river === null) return;
  const dist = Math.abs(index - river.scrollPosition());
  river.glideTo(index, Math.max(350, Math.min(650, 700 - dist * 100)));
};

const glideHome = (): void => glideToCard(anchorIndex());

const currentRegion = (): RiverV2Region => ({
  x: 0,
  y: BEZEL_H,
  width: window.innerWidth,
  height: Math.max(240, window.innerHeight - BEZEL_H - TIMELINE_H),
});

const ensureFloor = (): HTMLDivElement => {
  if (floor !== null) return floor;
  const node = document.createElement('div');
  node.id = 'queue-river-floor';
  document.body.append(node);
  floor = node;
  return node;
};

const ensureTitle = (): HTMLDivElement => {
  if (titleEl !== null) return titleEl;
  const node = document.createElement('div');
  node.id = 'queue-title';
  document.body.append(node);
  titleEl = node;
  return node;
};

const ensureClear = (): HTMLDivElement => {
  if (clearEl !== null) return clearEl;
  const node = document.createElement('div');
  node.id = 'queue-clear';
  node.textContent = CLEAR_IDLE;
  node.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!clearArmed) {
      clearArmed = true;
      syncClearWord();
      return;
    }
    performClear();
  });
  node.addEventListener('wheel', (e) => {
    const root = document.getElementById('queue-river');
    if (root === null) return;
    e.preventDefault();
    root.dispatchEvent(new WheelEvent('wheel', { deltaX: e.deltaX, deltaY: e.deltaY, bubbles: true, cancelable: true }));
  }, { passive: false });
  document.body.append(node);
  clearEl = node;
  return node;
};

const ensureNote = (): HTMLDivElement => {
  if (noteEl !== null) return noteEl;
  const node = document.createElement('div');
  node.className = 'queue-void-note';
  const main = document.createElement('div');
  main.className = 'queue-void-note-main';
  main.textContent = 'No songs in queue';
  node.append(main);
  node.append(buildVoidDust());
  document.getElementById('queue-river')?.append(node);
  noteEl = node;
  return node;
};

const queueTitleText = (): string => {
  const n = player.queueTracks.length;
  return n === 1 ? '1 song in queue' : `${n} songs in queue`;
};

const clearable = (): boolean => {
  const len = player.queueTracks.length;
  if (len === 0) return false;
  return player.queuePosition >= 0 ? len > 1 : true;
};

const syncTitle = (): void => {
  if (titleEl === null) return;
  titleEl.textContent = queueTitleText();
};

const syncClearWord = (): void => {
  if (clearEl === null) return;
  const show = opened && !closing && clearable();
  clearEl.textContent = clearArmed ? CLEAR_ARMED : CLEAR_IDLE;
  clearEl.classList.toggle('armed', clearArmed);
  clearEl.classList.toggle('on', show);
};

const syncVoidNote = (): void => {
  if (noteEl === null) return;
  noteEl.classList.toggle('on', opened && !closing && player.queueTracks.length === 0);
};

const resetClear = (): void => {
  clearArmed = false;
  syncClearWord();
};

const performClear = (): void => {
  clearArmed = false;
  syncClearWord();
  player.clearQueueExceptCurrent();
  glideHome();
};

const syncCommitted = (): void => {
  const cur = player.currentTrack;
  river?.setCommitted(cur !== null ? cur.id : null);
};

const activate = (id: string | null): void => {
  if (id === null) return;
  const cur = player.currentTrack;
  if (cur !== null && cur.id === id) void openNowPlaying();
};

const sync = (follow: boolean): void => {
  if (!opened || closing) return;
  const anchor = anchorIndex();
  if (follow) {
    river?.setEntries(displayEntries());
    glideHome();
  } else {
    const atHome = Math.abs((river?.scrollPosition() ?? anchor) - lastAnchor) < 0.06;
    river?.setEntries(displayEntries(), atHome ? anchor : undefined);
  }
  lastAnchor = anchor;
  syncCommitted();
  syncTitle();
  syncClearWord();
  syncVoidNote();
};

// every open lands on the first lit card — the now song, centered (owner
// ruling 2026-11-30): a quick reopen carries no old reading position
const land = (): void => {
  river?.setEntries(displayEntries());
  river?.scrollTo(anchorIndex());
  lastAnchor = anchorIndex();
  syncCommitted();
  syncTitle();
  syncClearWord();
  syncVoidNote();
};

export const queueRiverSurface = {
  open(): boolean {
    if (closing) {
      closing = false;
      river?.setDragProxyClosing(false);
      window.clearTimeout(closeTimer);
      const el = document.getElementById('queue-river');
      if (el !== null) {
        el.classList.add('pre');
        void el.offsetWidth;
        el.classList.remove('pre');
      }
      ensureFloor().classList.add('on');
      seatBetweenInstruments(ensureTitle());
      ensureTitle().classList.add('on');
      land();
      river?.setVisible(true);
      resetClear();
      return true;
    }
    if (opened) return false;
    opened = true;
    river?.setDragProxyClosing(false);
    window.clearTimeout(closeTimer);
    land();
    river?.setVisible(true);
    const el = document.getElementById('queue-river');
    if (el !== null) {
      el.classList.add('pre');
      void el.offsetWidth;
      el.classList.remove('pre');
    }
    ensureFloor().classList.add('on');
    seatBetweenInstruments(ensureTitle());
    ensureTitle().classList.add('on');
    resetClear();
    appBus.emit('queue-river-opened', {});
    return true;
  },
  close(): boolean {
    if (!opened || closing) return false;
    closing = true;
    river?.setDragProxyClosing(true);
    resetClear();
    ensureFloor().classList.remove('on');
    ensureTitle().classList.remove('on');
    document.getElementById('queue-river')?.classList.add('pre');
    closeTimer = window.setTimeout(() => {
      river?.setVisible(false);
      document.getElementById('queue-river')?.classList.remove('pre');
      opened = false;
      closing = false;
      appBus.emit('queue-river-closed', {});
    }, WORLD_MS + 60);
    return true;
  },
  toggle(): boolean {
    if (opened) return this.close();
    return this.open();
  },
  isOpen(): boolean {
    return opened;
  },
  park(): void {
    river?.park();
  },
  unpark(): void {
    river?.unpark();
  },
  activateCenter(): void {
    if (!opened) return;
    activate(river?.centerId() ?? null);
  },
  arrowStep(dir: 1 | -1, repeat = false): void {
    if (!opened) return;
    if (repeat) river?.stepHold(dir);
    else river?.step(dir);
  },
  arrowRelease(): void {
    if (!opened) return;
    river?.stepRelease();
  },
};

export function initQueueRiverSurface(): void {
  if (river !== null) return;
  river = createRiverV2();
  river.setLayout({ ring: false, smallSetPin: false, reorder: true, plainEnds: true, edgeScrub: true, tableSlots: 64, warmBand: false });
  river.onHome(() => {
    glideHome();
  });
  river.onEntryActivated((id) => {
    if (!opened || closing) return;
    activate(id);
  });
  river.onEntryContext((id, card) => {
    if (!opened || closing) return;
    const index = Number(card.dataset.index ?? '-1');
    const track = player.queueTracks[index];
    if (track === undefined) return;
    openSongMenu({ track, host: card, queue: { index } });
  });
  river.onEntryReordered((from, gap) => {
    if (!opened) return;
    player.moveTrack(from, gap);
  });
  river.onDragEnd((index) => {
    if (!opened || closing || index < 0) return;
    if (index < player.queuePosition) glideHome();
    else glideToCard(index);
  });
  river.mount(currentRegion(), window.devicePixelRatio || 1, 'queue-river');
  river.setVisible(false);
  ensureFloor();
  ensureTitle();
  ensureClear();
  ensureNote();

  window.addEventListener('pointerdown', (e) => {
    if (!clearArmed) return;
    if (clearEl !== null && clearEl.contains(e.target as Node)) return;
    clearArmed = false;
    syncClearWord();
  }, true);

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !clearArmed) return;
    e.preventDefault();
    e.stopPropagation();
    clearArmed = false;
    syncClearWord();
  }, true);

  window.addEventListener('resize', () => {
    river?.setRegion(currentRegion(), window.devicePixelRatio || 1);
  });

  player.bus.on('trackChanged', () => sync(true));
  player.bus.on('queueMutated', () => sync(false));

  (window as unknown as { __queueRiver?: unknown }).__queueRiver = {
    open: () => queueRiverSurface.open(),
    close: () => queueRiverSurface.close(),
    toggle: () => queueRiverSurface.toggle(),
    isOpen: () => opened,
    ids: () => displayEntries().map((e) => e.id),
    ghostIds: () =>
      displayEntries()
        .filter((e) => e.ghost === true)
        .map((e) => e.id),
    centerId: () => river?.centerId() ?? null,
    scroll: () => river?.scrollPosition() ?? 0,
    anchor: () => anchorIndex(),
    glide: () => river?.glideTo(anchorIndex()),
    title: () => titleEl?.textContent ?? null,
    voidNote: () => noteEl?.classList.contains('on') ?? false,
    clearWord: () => clearEl?.textContent ?? null,
    clearState: () => ({
      armed: clearArmed,
      shown: clearEl?.classList.contains('on') ?? false,
    }),
  };
}
