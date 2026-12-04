import { appBus } from '../core/appBus';
import { mediaUrl, player } from '../core/player';
import { deriveRowWash } from '../core/palette';
import { mostPlayed } from '../core/mostPlayed';
import { crownGlow, shuffledAvoidingHead } from '../core/songActions';
import { seatCrownOnShelf, thumbOf } from '../core/dom';
import { buildVoidDust } from './starfield';
import { openSongMenu } from './songMenu';
import { openNowPlaying } from './overlay';
import { createRiverV2 } from './riverV2';
import type { RiverV2Entry, RiverV2Region } from './riverV2';
import type { IndexedTrack } from '../../shared/types';

const BEZEL_H = 52;
const TIMELINE_H = 62;
const SINK_MS = 240;
const FLOOR_DELAY_MS = 360;
const PINNED_SMALL_CARDS = 5;
const WORLD_SIZE = 25;

let river: ReturnType<typeof createRiverV2> | null = null;
let floor: HTMLDivElement | null = null;
let titleEl: HTMLDivElement | null = null;
let playBtnEl: HTMLButtonElement | null = null;
let shuffleBtnEl: HTMLButtonElement | null = null;
let floorTimer = 0;
let opened = false;
let closing = false;
let tracks: IndexedTrack[] = [];
let closeCalls = 0;

const entriesFrom = (list: IndexedTrack[]): RiverV2Entry[] =>
  list.map((track) => {
    const album = track.album !== null && track.album.trim() !== '' ? track.album : '';
    return {
      id: track.id,
      title: track.title,
      meta: album !== '' ? [album] : [],
      art: track.artFile !== null ? mediaUrl(track.artFile) : null,
      artThumb: track.artFile !== null ? mediaUrl(thumbOf(track.artFile)) : null,
      tone: deriveRowWash(track.palette, track.paletteWeights),
    };
  });

const currentRegion = (): RiverV2Region => ({
  x: 0,
  y: BEZEL_H,
  width: window.innerWidth,
  height: Math.max(240, window.innerHeight - BEZEL_H - TIMELINE_H),
});

const syncCommitted = (): void => {
  const cur = player.currentTrack;
  river?.setCommitted(cur !== null && tracks.some((t) => t.id === cur.id) ? cur.id : null);
};

const ensureFloor = (): HTMLDivElement => {
  if (floor !== null) return floor;
  const node = document.createElement('div');
  node.id = 'most-played-river-floor';
  document.body.append(node);
  floor = node;
  return node;
};

const ensureTitle = (): HTMLDivElement => {
  if (titleEl === null) {
    const node = document.createElement('div');
    node.id = 'most-played-title';
    const nameEl = document.createElement('div');
    nameEl.className = 'world-title-name';
    const actions = document.createElement('div');
    actions.className = 'world-crown-actions';
    const playBtn = document.createElement('button');
    playBtn.type = 'button';
    playBtn.className = 'world-crown-word';
    playBtn.textContent = 'Play';
    const shuffleBtn = document.createElement('button');
    shuffleBtn.type = 'button';
    shuffleBtn.className = 'world-crown-word';
    shuffleBtn.textContent = 'Shuffle';
    actions.append(playBtn, shuffleBtn);
    actions.addEventListener('pointerdown', (e) => e.stopPropagation());
    actions.addEventListener('click', (e) => e.stopPropagation());
    playBtn.addEventListener('click', () => mostPlayedRiverSurface.playAll());
    shuffleBtn.addEventListener('click', () => mostPlayedRiverSurface.shuffleAll());
    playBtnEl = playBtn;
    shuffleBtnEl = shuffleBtn;
    const extra = document.createElement('div');
    extra.className = 'world-crown-extra';
    extra.append(actions);
    node.append(nameEl, extra);
    document.body.append(node);
    titleEl = node;
  }
  const nameEl = titleEl.querySelector<HTMLDivElement>('.world-title-name');
  if (nameEl !== null) nameEl.textContent = 'In Orbit';
  seatCrownOnShelf(titleEl);
  return titleEl;
};

const syncCrown = (): void => {
  if (titleEl === null) return;
  titleEl.querySelector('.world-crown-actions')?.classList.toggle('on', opened && tracks.length > 0);
  syncGlow();
};

const syncGlow = (): void => {
  const glow = opened ? crownGlow(tracks.map((t) => t.id)) : null;
  playBtnEl?.classList.toggle('lit', glow === 'play');
  shuffleBtnEl?.classList.toggle('lit', glow === 'shuffle');
};

const playingIdx = (): number => {
  const cur = player.currentTrack;
  if (cur === null) return -1;
  return tracks.findIndex((t) => t.id === cur.id);
};

const load = (): boolean => {
  const list = mostPlayed.top(WORLD_SIZE);
  river?.setLayout({ ring: list.length > PINNED_SMALL_CARDS, smallSetPin: false, plainEnds: true, reorder: false });
  tracks = list.map((item) => item.track);
  river?.setEntries(entriesFrom(tracks));
  return true;
};

export const mostPlayedRiverSurface = {
  prebuild(): boolean {
    if (opened) return true;
    if (!load()) return false;
    river?.scrollTo(playingIdx() >= 0 ? playingIdx() : 0);
    syncCommitted();
    river?.setVisible(true);
    document.getElementById('most-played-river')?.classList.add('pre');
    return true;
  },
  open(): boolean {
    const fresh = !opened;
    if (!load()) return false;
    river?.scrollTo(playingIdx() >= 0 ? playingIdx() : 0);
    syncCommitted();
    opened = true;
    closing = false;
    ensureTitle().classList.add('on');
    syncCrown();
    const el = document.getElementById('most-played-river');
    river?.setVisible(true);
    if (fresh && el !== null) {
      el.classList.add('pre');
      void el.offsetWidth;
      el.classList.remove('pre');
      if (floorTimer !== 0) window.clearTimeout(floorTimer);
      floorTimer = window.setTimeout(() => {
        floorTimer = 0;
        if (opened && !closing) ensureFloor().classList.add('on');
      }, FLOOR_DELAY_MS);
    }
    appBus.emit('most-played-opened', {});
    return true;
  },
  close(): boolean {
    closeCalls += 1;
    if (!opened || closing) return false;
    closing = true;
    if (floorTimer !== 0) {
      window.clearTimeout(floorTimer);
      floorTimer = 0;
    }
    floor?.classList.remove('on');
    titleEl?.classList.remove('on');
    document.getElementById('most-played-river')?.classList.add('sinking');
    window.setTimeout(() => {
      river?.setVisible(false);
      document.getElementById('most-played-river')?.classList.remove('sinking');
      document.getElementById('most-played-river')?.classList.remove('pre');
      opened = false;
      tracks = [];
      syncCrown();
      appBus.emit('most-played-closed', {});
      window.setTimeout(() => {
        closing = false;
      }, 700);
    }, SINK_MS);
    return true;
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
    const id = river?.centerId() ?? null;
    if (id === null) return;
    this.playTrack(id);
  },
  playTrack(id: string): void {
    const idx = tracks.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const cur = player.currentTrack;
    if (cur !== null && cur.id === id) {
      openNowPlaying();
      return;
    }
    player.setContext(tracks, idx);
    syncCommitted();
    river?.glideTo(idx, 400);
  },
  playAll(): void {
    if (tracks.length === 0) return;
    player.setContext(tracks, 0);
    syncCommitted();
    river?.glideTo(0, 400);
  },
  shuffleAll(): void {
    if (tracks.length === 0) return;
    const cur = player.currentTrack;
    player.setContext(shuffledAvoidingHead(tracks, cur?.id ?? null), 0);
    syncCommitted();
    river?.glideTo(playingIdx(), 400);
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

export function initMostPlayedRiverSurface(): void {
  if (river !== null) return;
  river = createRiverV2();
  river.setLayout({ ring: false, smallSetPin: false, plainEnds: true, reorder: false });
  river.onHome(() => {
    const idx = playingIdx();
    river?.glideTo(idx >= 0 ? idx : 0);
  });
  river.onEntryActivated((id) => {
    if (!opened) return;
    mostPlayedRiverSurface.playTrack(id);
  });
  river.onEntryContext((id, card) => {
    if (!opened) return;
    const track = tracks.find((t) => t.id === id);
    if (track === undefined) return;
    openSongMenu({ track, host: card });
  });
  river.mount(currentRegion(), window.devicePixelRatio || 1, 'most-played-river');
  river.setVisible(false);
  const noteEl = document.createElement('div');
  noteEl.className = 'playlist-void-note';
  noteEl.append(buildVoidDust());
  document.getElementById('most-played-river')?.append(noteEl);

  window.addEventListener('resize', () => {
    river?.setRegion(currentRegion(), window.devicePixelRatio || 1);
  });

  appBus.on('track-selected', () => {
    if (opened) syncCommitted();
  });

  player.bus.on('queueMutated', () => {
    if (opened) syncGlow();
  });

  mostPlayed.onChange(() => {
    if (!opened) return;
    const pos = river?.scrollPosition() ?? 0;
    if (mostPlayed.top(WORLD_SIZE).length === 0) {
      mostPlayedRiverSurface.close();
      return;
    }
    if (!load()) return;
    river?.scrollTo(Math.min(pos, tracks.length - 1));
    syncCommitted();
  });

  (window as unknown as { __mostPlayed?: unknown }).__mostPlayed = {
    open: () => mostPlayedRiverSurface.open(),
    close: () => mostPlayedRiverSurface.close(),
    isOpen: () => opened,
    ids: () => tracks.map((t) => t.id),
    titles: () => tracks.map((t) => t.title),
  };
}
