import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { mediaUrl, player } from '../core/player';
import { seatBetweenInstruments, thumbOf } from '../core/dom';
import { crownGlow, shuffledAvoidingHead } from '../core/songActions';
import { createRiverV2 } from './riverV2';
import { openNowPlaying } from './overlay';
import { openSongMenu } from './songMenu';
import type { RiverV2Entry, RiverV2Region } from './riverV2';
import type { IndexedTrack } from '../../shared/types';

const BEZEL_H = 52;
const TIMELINE_H = 62;
const SINK_MS = 240;
const TRANSIT_RETURN_DELAY = 60;
const TRANSIT_RETURN_TOTAL = SINK_MS + TRANSIT_RETURN_DELAY + 400;
const FLOOR_DELAY_MS = 360;
const PINNED_SMALL_CARDS = 5;

let river: ReturnType<typeof createRiverV2> | null = null;
let floor: HTMLDivElement | null = null;
let titleEl: HTMLDivElement | null = null;
let playBtnEl: HTMLButtonElement | null = null;
let shuffleBtnEl: HTMLButtonElement | null = null;
let floorTimer = 0;
let opened = false;
let closing = false;
let closeCalls = 0;
let feed: IndexedTrack[] = [];
let displaySwap = false;
let lastFeedSig: string | null = null;

const feedSig = (tracks: IndexedTrack[]): string =>
  tracks
    .map((t) => `${t.id}|${t.title}|${t.artFile ?? ''}|${t.palette?.join(',') ?? ''}`)
    .join('\u0001');

const buildFeed = (): IndexedTrack[] => {
  const result = libraryStore.result;
  if (result === null || !result.ok) return [];
  return [...result.tracks];
};

const entriesFrom = (tracks: IndexedTrack[]): RiverV2Entry[] =>
  tracks.map((track) => ({
    id: track.id,
    title: track.title,
    meta: [track.artist ?? 'Unknown Artist'],
    art: track.artFile !== null ? mediaUrl(track.artFile) : null,
    artThumb: track.artFile !== null ? mediaUrl(thumbOf(track.artFile)) : null,
  }));

// Full parity with the artist-river grammar: bounded scroll up to 5, ring from 6,
// and the 2-card swap (the first card takes the center seat).
const toEntry = (feedIdx: number): number =>
  displaySwap ? (feedIdx === 0 ? 1 : feedIdx === 1 ? 0 : feedIdx) : feedIdx;

const syncAllLayout = (): void => {
  river?.setLayout({ ring: feed.length > PINNED_SMALL_CARDS, smallSetPin: false, plainEnds: true });
};

const entryList = (): RiverV2Entry[] => {
  const list = entriesFrom(feed);
  displaySwap = feed.length >= 2 && feed.length <= PINNED_SMALL_CARDS;
  if (displaySwap) {
    const first = list[0];
    const second = list[1];
    if (first !== undefined && second !== undefined) {
      list[0] = second;
      list[1] = first;
    }
  }
  return list;
};

const currentRegion = (): RiverV2Region => ({
  x: 0,
  y: BEZEL_H,
  width: window.innerWidth,
  height: Math.max(240, window.innerHeight - BEZEL_H - TIMELINE_H),
});

const playingIndex = (): number => {
  const cur = player.currentTrack;
  if (cur === null) return -1;
  return feed.findIndex((t) => t.id === cur.id);
};

const homeTarget = (): number => {
  const idx = playingIndex();
  return idx >= 0 ? idx : 0;
};

const syncCommitted = (): void => {
  const cur = player.currentTrack;
  river?.setCommitted(cur !== null && feed.some((t) => t.id === cur.id) ? cur.id : null);
};

// the All Artists crown: the name on the shared seat, the play and shuffle
// words beneath meaning the whole library in the river's own order
// (owner ruling 2026-11-30); an empty library keeps no words
const ensureTitle = (): HTMLDivElement => {
  if (titleEl === null) {
    const node = document.createElement('div');
    node.id = 'all-title';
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
    playBtn.addEventListener('click', () => allArtistsSurface.playAll());
    shuffleBtn.addEventListener('click', () => allArtistsSurface.shuffleAll());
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
  if (nameEl !== null) nameEl.textContent = 'All artists';
  seatBetweenInstruments(titleEl);
  return titleEl;
};

const syncCrown = (): void => {
  titleEl?.querySelector('.world-crown-actions')?.classList.toggle('on', opened && feed.length > 0);
  syncGlow();
};

// the words mean the whole library in the river's order; the glow reports
// whether the queue still is exactly that
const syncGlow = (): void => {
  const glow = opened ? crownGlow(feed.map((t) => t.id)) : null;
  playBtnEl?.classList.toggle('lit', glow === 'play');
  shuffleBtnEl?.classList.toggle('lit', glow === 'shuffle');
};

const ensureFloor = (): HTMLDivElement => {
  if (floor !== null) return floor;
  const node = document.createElement('div');
  node.id = 'all-river-floor';
  document.body.append(node);
  floor = node;
  return node;
};

export const allArtistsSurface = {
  prebuild(): boolean {
    feed = buildFeed();
    if (feed.length === 0) return false;
    syncAllLayout();
    river?.setEntries(entryList());
    river?.scrollTo(toEntry(homeTarget()));
    syncCommitted();
    river?.setVisible(true);
    document.getElementById('all-river')?.classList.add('pre');
    return true;
  },
  open(): boolean {
    feed = buildFeed();
    if (feed.length === 0) return false;
    const fresh = !opened;
    lastFeedSig = feedSig(feed);
    syncAllLayout();
    river?.setEntries(entryList());
    river?.scrollTo(toEntry(homeTarget()));
    syncCommitted();
    opened = true;
    closing = false;
    const el = document.getElementById('all-river');
    river?.setVisible(true);
    ensureTitle().classList.add('on');
    syncCrown();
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
    appBus.emit('all-river-opened', {});
    return true;
  },
  arrowStep(dir: 1 | -1, repeat = false): void {
    if (!opened) return;
    if (repeat) river?.stepHold(dir);
    else river?.step(dir);
  },
  glideToTrack(id: string): boolean {
    if (!opened) return false;
    const idx = feed.findIndex((t) => t.id === id);
    if (idx < 0) return false;
    syncCommitted();
    river?.glideTo(toEntry(idx));
    return true;
  },
  arrowRelease(): void {
    if (!opened) return;
    river?.stepRelease();
  },
  activateCenter(): void {
    if (!opened) return;
    const id = river?.centerId() ?? null;
    if (id === null) return;
    const track = feed.find((t) => t.id === id);
    if (track === undefined) return;
    const cur = player.currentTrack;
    if (cur === null || cur.absPath !== track.absPath) {
      player.playSingle(track);
      syncCommitted();
    } else {
      openNowPlaying();
    }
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
    document.getElementById('all-river')?.classList.add('sinking');
    window.setTimeout(() => {
      river?.setVisible(false);
      document.getElementById('all-river')?.classList.remove('sinking');
      document.getElementById('all-river')?.classList.remove('pre');
      opened = false;
      feed = [];
      syncCrown();
      appBus.emit('all-river-closed', {});
      window.setTimeout(() => {
        closing = false;
      }, TRANSIT_RETURN_TOTAL);
    }, SINK_MS);
    return true;
  },
  // the crown words: the whole library, in the river's own order — or the
  // same songs mixed, never starting on the song already playing
  // (owner ruling 2026-11-30)
  playAll(): void {
    feed = buildFeed();
    if (feed.length === 0) return;
    player.setContext(feed, 0);
    syncCommitted();
    river?.glideTo(toEntry(homeTarget()), 400);
  },
  shuffleAll(): void {
    feed = buildFeed();
    if (feed.length === 0) return;
    const cur = player.currentTrack;
    player.setContext(shuffledAvoidingHead(feed, cur?.id ?? null), 0);
    syncCommitted();
    river?.glideTo(toEntry(homeTarget()), 400);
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
};

export function initAllArtistsSurface(): void {
  if (river !== null) return;
  river = createRiverV2();
  syncAllLayout();
  river.onHome(() => {
    river?.glideTo(toEntry(homeTarget()));
  });
  river.onEntryActivated((id) => {
    if (!opened) return;
    const idx = feed.findIndex((t) => t.id === id);
    const track = feed[idx];
    if (idx < 0 || track === undefined) return;
    const cur = player.currentTrack;
    if (cur === null || cur.absPath !== track.absPath) {
      player.playSingle(track);
      syncCommitted();
      river?.glideTo(toEntry(idx), 400);
    } else {
      openNowPlaying();
    }
  });
  river.onEntryContext((id, card) => {
    if (!opened) return;
    const track = feed.find((t) => t.id === id);
    if (track === undefined) return;
    openSongMenu({ track, host: card });
  });
  river.mount(currentRegion(), window.devicePixelRatio || 1, 'all-river');
  river.setVisible(false);

  window.addEventListener('resize', () => {
    river?.setRegion(currentRegion(), window.devicePixelRatio || 1);
  });

  appBus.on('track-selected', () => {
    if (opened) syncCommitted();
    syncGlow();
  });

  player.bus.on('queueMutated', () => {
    if (opened) syncGlow();
  });

  appBus.on('reveal-playing', () => {
    if (!opened) return;
    river?.glideTo(toEntry(homeTarget()));
  });

  libraryStore.onChange(() => {
    if (!opened) return;
    const next = buildFeed();
    const sig = feedSig(next);
    if (sig === lastFeedSig) return;
    lastFeedSig = sig;
    feed = next;
    syncAllLayout();
    river?.setEntries(entryList());
    river?.scrollTo(toEntry(homeTarget()));
    syncGlow();
    syncCommitted();
  });

  (window as unknown as { __allRiver?: unknown }).__allRiver = {
    open: () => allArtistsSurface.open(),
    close: () => allArtistsSurface.close(),
    isOpen: () => opened,
    closing: () => closing,
    closeCalls: () => closeCalls,
    centerId: () => river?.centerId() ?? null,
    titles: () => feed.map((t) => t.title),
    ids: () => feed.map((t) => t.id),
    scroll: () => river?.scrollPosition() ?? 0,
    playingId: () => player.currentTrack?.id ?? null,
    playAll: () => allArtistsSurface.playAll(),
    shuffleAll: () => allArtistsSurface.shuffleAll(),
    wordsOn: () => titleEl?.querySelector('.world-crown-actions')?.classList.contains('on') ?? false,
  };
}
