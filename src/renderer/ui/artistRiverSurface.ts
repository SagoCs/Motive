import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { mediaUrl, player } from '../core/player';
import { primaryOf } from '../core/searchIndex';
import { deriveRowWash } from '../core/palette';
import { seatBetweenInstruments, thumbOf } from '../core/dom';
import { crownGlow, shuffledAvoidingHead } from '../core/songActions';
import { createRiverV2 } from './riverV2';
import { buildVoidDust } from './starfield';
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
let emptyNote: HTMLDivElement | null = null;
let titleEl: HTMLDivElement | null = null;
let playBtnEl: HTMLButtonElement | null = null;
let shuffleBtnEl: HTMLButtonElement | null = null;
let floorTimer = 0;
let opened = false;
let closing = false;
let dimAlbum: string | null = null;
let dimSpanDisplay: { first: number; last: number } | null = null;
let artistName: string | null = null;
let feed: IndexedTrack[] = [];
let displaySwap = false;
let closeCalls = 0;
let lastFeedSig: string | null = null;

const feedSig = (tracks: IndexedTrack[]): string =>
  tracks
    .map((t) => `${t.id}|${t.title}|${t.artFile ?? ''}|${t.palette?.join(',') ?? ''}`)
    .join('\u0001');

interface AlbumGroup {
  year: number;
  first: number;
  tracks: IndexedTrack[];
}

const buildFeed = (name: string): IndexedTrack[] => {
  const result = libraryStore.result;
  const collected: IndexedTrack[] = [];
  if (result === null || !result.ok) return collected;
  for (const track of result.tracks) {
    const primary = primaryOf(track);
    if (primary !== null && primary.trim() !== '' && primary === name) collected.push(track);
  }
  const albums = new Map<string, AlbumGroup>();
  collected.forEach((track, index) => {
    const key = track.album !== null && track.album.trim() !== '' ? track.album : '';
    let group = albums.get(key);
    if (group === undefined) {
      group = { year: track.year ?? -1, first: index, tracks: [] };
      albums.set(key, group);
    }
    if ((track.year ?? -1) > group.year) group.year = track.year ?? -1;
    group.tracks.push(track);
  });
  const ordered: IndexedTrack[] = [];
  const groups = [...albums.values()].sort((a, b) => b.year - a.year || a.first - b.first);
  for (const group of groups) {
    group.tracks
      .map((track, index) => ({ track, index }))
      .sort((a, b) => {
        const na = a.track.trackNo ?? Number.MAX_SAFE_INTEGER;
        const nb = b.track.trackNo ?? Number.MAX_SAFE_INTEGER;
        return na === nb ? a.index - b.index : na - nb;
      })
      .forEach(({ track }) => ordered.push(track));
  }
  return ordered;
};

const entriesFrom = (tracks: IndexedTrack[]): RiverV2Entry[] =>
  tracks.map((track) => ({
    id: track.id,
    title: track.title,
    meta: track.album !== null && track.album.trim() !== '' ? [track.album] : [],
    art: track.artFile !== null ? mediaUrl(track.artFile) : null,
    artThumb: track.artFile !== null ? mediaUrl(thumbOf(track.artFile)) : null,
    tone: deriveRowWash(track.palette, track.paletteWeights),
  }));

const toEntry = (feedIdx: number): number =>
  displaySwap ? (feedIdx === 0 ? 1 : feedIdx === 1 ? 0 : feedIdx) : feedIdx;

const syncRiverLayout = (): void => {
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

const syncCommitted = (): void => {
  const cur = player.currentTrack;
  river?.setCommitted(cur !== null && feed.some((t) => t.id === cur.id) ? cur.id : null);
};

const dimHomeIndex = (): number => {
  if (dimAlbum === null) return -1;
  const cur = player.currentTrack;
  if (cur !== null) {
    const idx = feed.findIndex((t) => t.id === cur.id);
    const track = feed[idx];
    if (idx >= 0 && track !== undefined && track.album === dimAlbum) return toEntry(idx);
  }
  const first = feed.findIndex((t) => t.album === dimAlbum);
  return first >= 0 ? toEntry(first) : -1;
};

const applyDim = (album: string): void => {
  const first = feed.findIndex((t) => t.album === album);
  if (first < 0) return;
  let last = first;
  while (last + 1 < feed.length && feed[last + 1]?.album === album) last += 1;
  dimAlbum = album;
  const lo = Math.min(first, last);
  const hi = Math.max(first, last);
  river?.setDimSpan(lo, hi, false);
  dimSpanDisplay = { first: toEntry(lo), last: toEntry(hi) };
  ensureTitle(artistName ?? '');
  const home = dimHomeIndex();
  river?.scrollTo(home >= 0 ? home : toEntry(first));
};

const clearDim = (): void => {
  dimAlbum = null;
  dimSpanDisplay = null;
  river?.setDimSpan(0, null);
};

const ensureFloor = (): HTMLDivElement => {
  if (floor !== null) return floor;
  const node = document.createElement('div');
  node.id = 'artist-river-floor';
  document.body.append(node);
  floor = node;
  return node;
};

// the artist crown: the name on the shared seat, and the play and shuffle
// words one clean step beneath — the same grammar as every world's crown
// (owner ruling 2026-11-30). Dimmed to an album, the words mean that album;
// idle, they mean the whole artist. The lit cards carry the "which album".
const ensureTitle = (name: string): HTMLDivElement => {
  if (titleEl === null) {
    const node = document.createElement('div');
    node.id = 'artist-title';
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
    playBtn.addEventListener('click', () => artistRiverSurface.playAll());
    shuffleBtn.addEventListener('click', () => artistRiverSurface.shuffleAll());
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
  if (nameEl !== null) nameEl.textContent = name;
  seatBetweenInstruments(titleEl);
  return titleEl;
};

const syncCrown = (): void => {
  titleEl?.querySelector('.world-crown-actions')?.classList.toggle('on', opened && feed.length > 0);
  syncGlow();
};

// dimmed to an album the words mean that album's slice; idle, the whole
// artist — the glow reports whichever the queue currently is
const syncGlow = (): void => {
  const candidate = dimAlbum !== null ? feed.filter((t) => t.album === dimAlbum).map((t) => t.id) : feed.map((t) => t.id);
  const glow = opened ? crownGlow(candidate) : null;
  playBtnEl?.classList.toggle('lit', glow === 'play');
  shuffleBtnEl?.classList.toggle('lit', glow === 'shuffle');
};

const playingFeedIndex = (): number => {
  const cur = player.currentTrack;
  if (cur === null) return -1;
  return feed.findIndex((t) => t.id === cur.id);
};

const clampScroll = (): number => river?.scrollPosition() ?? 0;

const syncEmptyNote = (): void => {
  emptyNote?.classList.toggle('on', opened && !closing && artistName !== null && feed.length === 0);
};

export const artistRiverSurface = {
  prebuild(name: string): boolean {
    if (artistName === name && feed.length > 0) return true;
    const tracks = buildFeed(name);
    if (tracks.length === 0) return false;
    artistName = name;
    feed = tracks;
    dimAlbum = null;
    syncRiverLayout();
    river?.setEntries(entryList());
    const playing = playingFeedIndex();
    river?.scrollTo(toEntry(playing >= 0 ? playing : 0));
    syncCommitted();
    river?.setVisible(true);
    document.getElementById('artist-river')?.classList.add('pre');
    return true;
  },
  open(name: string, opts?: { dimToAlbum?: string; focusTrackId?: string }): boolean {
    const fresh = !opened || artistName !== name;
    if (artistName !== name || feed.length === 0) {
      const tracks = buildFeed(name);
      if (tracks.length === 0) return false;
      artistName = name;
      feed = tracks;
      dimAlbum = null;
      lastFeedSig = feedSig(feed);
      syncRiverLayout();
      river?.setEntries(entryList());
    }
    const playing = playingFeedIndex();
    river?.scrollTo(toEntry(playing >= 0 ? playing : 0));
    if (opts?.focusTrackId !== undefined) {
      const fi = feed.findIndex((t) => t.id === opts.focusTrackId);
      if (fi >= 0) river?.scrollTo(toEntry(fi));
    }
    syncCommitted();
    syncEmptyNote();
    opened = true;
    closing = false;
    const el = document.getElementById('artist-river');
    river?.setVisible(true);
    ensureTitle(name).classList.add('on');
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
    if (opts?.dimToAlbum !== undefined && opts.dimToAlbum !== null) applyDim(opts.dimToAlbum);
    appBus.emit('artist-river-opened', { artist: name });
    return true;
  },
  openDim(name: string, album: string): boolean {
    return this.open(name, { dimToAlbum: album });
  },
  removeDim(): boolean {
    if (dimAlbum === null) return false;
    clearDim();
    return true;
  },
  albumStep(dir: 1 | -1, repeat = false): void {
    if (!opened || feed.length === 0) return;
    if (repeat) {
      river?.stepHold(dir);
      return;
    }
    const n = feed.length;
    const current = ((Math.round(clampScroll()) % n) + n) % n;
    const bounds: number[] = [0];
    for (let i = 1; i < feed.length; i++) {
      if (feed[i]?.album !== feed[i - 1]?.album) bounds.push(i);
    }
    const entryBounds = bounds.map(toEntry).sort((a, b) => a - b);
    let target: number;
    if (dir === 1) {
      const next = entryBounds.find((b) => b > current + 0.01);
      if (next === undefined) return;
      target = next;
    } else {
      const below = entryBounds.filter((b) => b < current - 0.01);
      if (below.length === 0) return;
      target = below[below.length - 1] ?? 0;
    }
    river?.glideTo(target);
  },
  arrowStep(dir: 1 | -1, repeat = false): void {
    if (!opened) return;
    if (repeat) river?.stepHold(dir);
    else river?.step(dir);
  },
  glideToTrack(id: string): boolean {
    if (!opened || artistName === null) return false;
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
    emptyNote?.classList.remove('on');
    document.getElementById('artist-river')?.classList.add('sinking');
    window.setTimeout(() => {
      river?.setVisible(false);
      document.getElementById('artist-river')?.classList.remove('sinking');
      document.getElementById('artist-river')?.classList.remove('pre');
      opened = false;
      dimAlbum = null;
      dimSpanDisplay = null;
      const name = artistName;
      artistName = null;
      feed = [];
      syncCrown();
      appBus.emit('artist-river-closed', { artist: name ?? '' });
      window.setTimeout(() => {
        closing = false;
      }, TRANSIT_RETURN_TOTAL);
    }, SINK_MS);
    return true;
  },
  // the crown words: dimmed to an album they mean that album; idle, the
  // whole artist — the queue becomes what you are looking at
  // (owner ruling 2026-11-30)
  playAll(): void {
    if (!opened || feed.length === 0) return;
    const list = dimAlbum !== null ? feed.filter((t) => t.album === dimAlbum) : feed;
    if (list.length === 0) return;
    player.setContext(list, 0);
    syncCommitted();
    const idx = playingFeedIndex();
    river?.glideTo(toEntry(idx >= 0 ? idx : 0), 400);
  },
  shuffleAll(): void {
    if (!opened || feed.length === 0) return;
    const list = dimAlbum !== null ? feed.filter((t) => t.album === dimAlbum) : feed;
    if (list.length === 0) return;
    const cur = player.currentTrack;
    player.setContext(shuffledAvoidingHead(list, cur?.id ?? null), 0);
    syncCommitted();
    const idx = playingFeedIndex();
    river?.glideTo(toEntry(idx >= 0 ? idx : 0), 400);
  },
  isOpen(): boolean {
    return opened;
  },
  activeName(): string | null {
    return opened ? artistName : null;
  },
  park(): void {
    river?.park();
  },
  unpark(): void {
    river?.unpark();
  },
};

export function initArtistRiverSurface(): void {
  if (river !== null) return;
  river = createRiverV2();
  syncRiverLayout();
  river.onHome(() => {
    if (dimAlbum !== null) {
      const home = dimHomeIndex();
      if (home >= 0) {
        river?.glideTo(home, 500);
        return;
      }
    }
    const idx = playingFeedIndex();
    river?.glideTo(toEntry(idx >= 0 ? idx : 0));
  });
  river.onSettle(() => {
    if (!opened || closing || dimAlbum === null) return;
    const span = dimSpanDisplay;
    if (span === null) return;
    const pos = river?.scrollPosition() ?? 0;
    if (pos >= span.first - 0.001 && pos <= span.last + 0.001) return;
    const home = dimHomeIndex();
    if (home < 0) return;
    const dist = Math.abs(home - pos);
    const duration = Math.max(350, Math.min(650, 700 - dist * 100));
    river?.glideTo(home, duration);
  });
  river.onEntryActivated((id) => {
    if (!opened) return;
    const idx = feed.findIndex((t) => t.id === id);
    const track = feed[idx];
    if (idx < 0 || track === undefined) return;
    if (dimAlbum !== null && track.album !== dimAlbum) return;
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
  river.mount(currentRegion(), window.devicePixelRatio || 1, 'artist-river');
  river.setVisible(false);
  emptyNote = document.createElement('div');
  emptyNote.className = 'artist-void-note';
  const noteMain = document.createElement('div');
  noteMain.className = 'artist-void-note-main';
  noteMain.textContent = 'This river has run dry';
  const noteHint = document.createElement('div');
  noteHint.className = 'artist-void-note-hint';
  noteHint.textContent = 'Esc to return';
  emptyNote.append(noteMain, noteHint);
  emptyNote.append(buildVoidDust());
  document.getElementById('artist-river')?.append(emptyNote);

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

  libraryStore.onChange(() => {
    if (!opened || artistName === null) return;
    const next = buildFeed(artistName);
    const sig = feedSig(next);
    if (sig === lastFeedSig) {
      syncEmptyNote();
      return;
    }
    lastFeedSig = sig;
    feed = next;
    syncEmptyNote();
    syncRiverLayout();
    river?.setEntries(entryList());
    const playing = playingFeedIndex();
    river?.scrollTo(toEntry(playing >= 0 ? playing : 0));
    if (dimAlbum !== null) applyDim(dimAlbum);
    syncCommitted();
    syncCrown();
  });

  (window as unknown as { __artistRiver?: unknown }).__artistRiver = {
    open: (name: string) => artistRiverSurface.open(name),
    close: () => artistRiverSurface.close(),
    isOpen: () => opened,
    closing: () => closing,
    closeCalls: () => closeCalls,
    dimAlbum: () => dimAlbum,
    openDim: (name: string, album: string) => artistRiverSurface.openDim(name, album),
    removeDim: () => artistRiverSurface.removeDim(),
    arrowStep: (dir: 1 | -1, repeat = false) => artistRiverSurface.arrowStep(dir, repeat),
    toDisplay: (feedIdx: number) => toEntry(feedIdx),
    albumStep: (dir: 1 | -1) => artistRiverSurface.albumStep(dir),
    centerId: () => river?.centerId() ?? null,
    artist: () => artistName,
    title: () => titleEl?.textContent ?? null,
    playAll: () => artistRiverSurface.playAll(),
    shuffleAll: () => artistRiverSurface.shuffleAll(),
    wordsOn: () => titleEl?.querySelector('.world-crown-actions')?.classList.contains('on') ?? false,
    litWord: () => (playBtnEl?.classList.contains('lit') === true ? 'play' : shuffleBtnEl?.classList.contains('lit') === true ? 'shuffle' : null),
    titles: () => feed.map((t) => t.title),
    ids: () => feed.map((t) => t.id),
    albums: () => feed.map((t) => t.album),
    years: () => feed.map((t) => t.year),
    trackNos: () => feed.map((t) => t.trackNo),
    scroll: () => river?.scrollPosition() ?? 0,
  };
}
