import { player } from '../core/player';
import { appBus } from '../core/appBus';
import { fallbackPalette, applyPalette, applyLyricsInk } from '../core/palette';
import { primaryOf } from '../core/searchIndex';
import { uiTheme } from '../core/uiTheme';
import { createLyrics, type LyricsState } from './lyrics';
import type { IndexedTrack, NowPlayingView } from '../../shared/types';
import { ICON_CLOSE, ICON_MAXIMIZE, ICON_MINIMIZE, ICON_SIGIL } from './icons';
import { mountHorizonWave } from './horizonWave';
import { attachHoverLabel } from './hoverLabels';
import { artistRiverSurface } from './artistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import { playlistRiverSurface } from './playlistRiverSurface';
import { queueRiverSurface } from './queueRiverSurface';
import { searchRoomSurface } from './searchRoomSurface';
import { shelfSurface } from './shelfSurface';
import { songsRoomSurface } from './songsRoomSurface';

interface LeftRoomHost {
  isOpen(): boolean;
  isLevel2?: () => boolean;
  activeFace(): { artUrl: string | null; initial: string };
  setHandoff(on: boolean): void;
  revealFromHandoff(): void;
}

const activeLeftRoom = (): LeftRoomHost | null => {
  if (artistRiverSurface.isOpen()) return artistRiverSurface;
  if (playlistRiverSurface.isOpen()) return playlistRiverSurface;
  if (mostPlayedRiverSurface.isOpen()) return mostPlayedRiverSurface;
  if (songsRoomSurface.isOpen()) return songsRoomSurface;
  return null;
};

const clearAllLeftRoomHandoffs = (): void => {
  artistRiverSurface.setHandoff(false);
  playlistRiverSurface.setHandoff(false);
  mostPlayedRiverSurface.setHandoff(false);
  songsRoomSurface.setHandoff(false);
};

let lyricsSyncHook: (() => void) | null = null;
let resetToSplitHook: (() => void) | null = null;
let cancelModeFlipHook: (() => void) | null = null;
let currentTrackArtHook: (() => string | null) | null = null;
let overlayClosing = false;
let searchHandoffPending = false;
let closeTimer = 0;
let handoffTimer = 0;
let revealTimer = 0;
let settleOverlayTimer = 0;
let slideGen = 0;

const clearOverlayRoomSettled = (): void => {
  if (settleOverlayTimer !== 0) {
    window.clearTimeout(settleOverlayTimer);
    settleOverlayTimer = 0;
  }
  if (
    !document.body.classList.contains('artist-room-open') &&
    !document.body.classList.contains('songs-room-open') &&
    !document.body.classList.contains('playlist-room-open') &&
    !document.body.classList.contains('most-played-room-open') &&
    !document.body.classList.contains('search-room-open') &&
    !document.body.classList.contains('queue-room-open') &&
    !document.body.classList.contains('settings-open')
  ) {
    document.body.classList.remove('room-settled');
  }
};

export function initOverlay(): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  const artHost = document.querySelector<HTMLDivElement>('#overlay-sigil');
  const titleEl = document.querySelector<HTMLHeadingElement>('#overlay-title');

  if (!overlay || !artHost || !titleEl) return;
  overlay.classList.add('align-left');

  artHost.classList.add('clickable');
  artHost.removeAttribute('title');
  titleEl.classList.add('clickable');
  titleEl.removeAttribute('title');

  // the window glyphs ride the expanded view: the bezel's own icons, no
  // boxes, and the hand is answered with a glow around the glyph
  // (owner ask 2026-11-30)
  const dragStrip = document.createElement('div');
  dragStrip.id = 'overlay-drag';
  dragStrip.className = 'window-drag';
  dragStrip.setAttribute('aria-hidden', 'true');
  overlay.append(dragStrip);

  const winRow = document.createElement('div');
  winRow.id = 'overlay-win';
  const mkWinBtn = (icon: string, label: string, cls: string, act: () => void): void => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls === '' ? 'overlay-win-btn' : `overlay-win-btn ${cls}`;
    b.setAttribute('aria-label', label);
    b.innerHTML = icon;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      act();
    });
    winRow.append(b);
  };
  mkWinBtn(ICON_MINIMIZE, 'Minimize', 'win-btn', () => window.mr.window.minimize());
  mkWinBtn(ICON_MAXIMIZE, 'Maximize', 'win-btn', () => window.mr.window.maximize());
  mkWinBtn(ICON_CLOSE, 'Close', 'win-btn win-close', () => window.mr.window.close());
  overlay.append(winRow);

  for (const side of ['left', 'right'] as const) {
    const zone = document.createElement('div');
    zone.className = `lyrics-zone zone-${side}`;
    zone.addEventListener('click', () => {
      if (!hasLyrics) return;
      savedView = side === 'left' ? 'split' : 'lyrics';
      applySavedView(true);
    });
    overlay.append(zone);
  }

  const modeDots = document.createElement('div');
  modeDots.id = 'mode-dots';
  for (const view of ['split', 'lyrics'] as const) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'mode-dot';
    dot.dataset.view = view;
    const word = view === 'split' ? 'Art + Lyrics' : 'Lyrics Only';
    dot.setAttribute('aria-label', word);
    attachHoverLabel(dot, word, 'left');
    dot.addEventListener('click', () => {
      if (!hasLyrics) {
        dot.classList.remove('reject-shake');
        void dot.offsetWidth;
        dot.classList.add('reject-shake');
        window.setTimeout(() => dot.classList.remove('reject-shake'), 340);
        return;
      }
      savedView = view;
      applySavedView(true);
    });
    modeDots.append(dot);
  }
  overlay.append(modeDots);

  let dotsHovered = false;
  let dotsTimer = 0;
  const scheduleDotsHide = (ms: number): void => {
    if (dotsTimer !== 0) window.clearTimeout(dotsTimer);
    dotsTimer = window.setTimeout(() => {
      dotsTimer = 0;
      if (!dotsHovered) modeDots.classList.remove('shown');
    }, ms);
  };
  const wakeModeDots = (ms = 2500): void => {
    modeDots.classList.add('shown');
    if (!dotsHovered) scheduleDotsHide(ms);
  };
  modeDots.addEventListener('pointerenter', () => {
    dotsHovered = true;
    if (dotsTimer !== 0) {
      window.clearTimeout(dotsTimer);
      dotsTimer = 0;
    }
    modeDots.classList.add('shown');
  });
  modeDots.addEventListener('pointerleave', () => {
    dotsHovered = false;
    scheduleDotsHide(500);
  });
  appBus.on('expanse-visibility', ({ open }) => {
    if (open) wakeModeDots(1000);
  });

  mountHorizonWave(overlay);

  const lyricsPane = document.getElementById('overlay-lyrics');
  const overlayBody = document.getElementById('overlay-body');
  const noLyricsPane = document.createElement('div');
  noLyricsPane.id = 'overlay-no-lyrics';
  const noLyricsTitle = document.createElement('div');
  noLyricsTitle.className = 'ov-nolyrics-title';
  const noLyricsArtist = document.createElement('div');
  noLyricsArtist.className = 'ov-nolyrics-artist';
  const noLyricsAlbum = document.createElement('div');
  noLyricsAlbum.className = 'ov-nolyrics-album';
  noLyricsPane.append(noLyricsTitle, noLyricsArtist, noLyricsAlbum);
  overlayBody?.append(noLyricsPane);
  let overlayLyrics: ReturnType<typeof createLyrics> | null = null;
  const syncLyricsPane = (): void => {
    if (overlay.hidden) return;
    lyricsSyncHook?.();
  };
  if (lyricsPane !== null) {
    overlayLyrics = createLyrics(
      lyricsPane,
      (state: LyricsState) => {
        hasLyrics = state === 'synced' || state === 'plain';
        lyricsResolved = hasLyrics || state === 'none';
        overlay.classList.toggle('with-lyrics', hasLyrics);
        lyricsPane.hidden = !hasLyrics;
        noLyricsPane.hidden = hasLyrics || !lyricsResolved;
        applySavedView();
      },
      undefined,
      { pannable: true },
    );
    lyricsSyncHook = () => overlayLyrics?.syncNow();
  }

  let current: IndexedTrack | null = null;
  let hasLyrics = false;
  let lyricsResolved = false;
  let savedView: NowPlayingView = 'split';

  let appliedView: string | null = null;
  let flipGen = 0;
  let flipTimer = 0;
  const applySavedView = (animateModeSwap = false): void => {
    const view: NowPlayingView = hasLyrics && savedView === 'lyrics' ? 'lyrics' : 'split';
    const viewChanged = appliedView !== null && appliedView !== view;
    appliedView = view;

    const noMotion = document.documentElement.classList.contains('no-motion');
    const canFlip =
      animateModeSwap &&
      viewChanged &&
      !overlay.hidden &&
      !noMotion &&
      lyricsPane !== null &&
      !lyricsPane.hidden;

    if (canFlip && lyricsPane !== null) {
      if (flipTimer !== 0) {
        window.clearTimeout(flipTimer);
        flipTimer = 0;
      }
      const myGen = ++flipGen;
      const toLyrics = view === 'lyrics';
      for (const dot of Array.from(modeDots.children)) {
        const d = dot as HTMLElement;
        d.classList.toggle('active', d.dataset.view === view);
        d.classList.toggle('locked', !hasLyrics);
      }
      if (!overlay.hidden) wakeModeDots(500);
      lyricsPane.style.transition =
        'opacity 100ms ease, transform 120ms cubic-bezier(0.22, 1, 0.36, 1)';
      lyricsPane.style.opacity = '0';
      lyricsPane.style.transform = `translate3d(${toLyrics ? '22px' : '-22px'}, 0, 0)`;

      if (toLyrics) {
        overlay.classList.add('mode-fading-art');
      }

      flipTimer = window.setTimeout(() => {
        if (myGen !== flipGen) return;
        overlay.classList.remove('mode-fading-art');
        overlayLyrics?.beginLayoutShift();
        overlay.classList.toggle('lyrics-mode', toLyrics);
        noLyricsPane.hidden = hasLyrics || !lyricsResolved || toLyrics;
        lyricsPane.style.transition = 'none';
        lyricsPane.style.opacity = '0';
        lyricsPane.style.transform = `translate3d(${toLyrics ? '-28px' : '28px'}, 0, 0) scale(${toLyrics ? 0.94 : 1.06})`;
        overlayLyrics?.relayout();
        void lyricsPane.offsetWidth;
        requestAnimationFrame(() => {
          if (myGen !== flipGen) return;
          lyricsPane.style.transition =
            'opacity 260ms ease, transform 320ms cubic-bezier(0.22, 1, 0.36, 1)';
          lyricsPane.style.opacity = '1';
          lyricsPane.style.transform = 'translate3d(0, 0, 0) scale(1)';
          flipTimer = window.setTimeout(() => {
            flipTimer = 0;
            if (myGen !== flipGen) return;
            lyricsPane.style.transition = '';
            lyricsPane.style.opacity = '';
            lyricsPane.style.transform = '';
          }, 340);
        });
      }, 105);
      return;
    }

    if (flipTimer !== 0) {
      window.clearTimeout(flipTimer);
      flipTimer = 0;
      ++flipGen;
    }
    if (lyricsPane !== null) {
      lyricsPane.style.transition = '';
      lyricsPane.style.opacity = '';
      lyricsPane.style.transform = '';
    }
    overlay.classList.remove('mode-fading-art');
    if (viewChanged) overlayLyrics?.beginLayoutShift();
    overlay.classList.toggle('lyrics-mode', view === 'lyrics');
    noLyricsPane.hidden = hasLyrics || !lyricsResolved || view === 'lyrics';
    for (const dot of Array.from(modeDots.children)) {
      const d = dot as HTMLElement;
      d.classList.toggle('active', d.dataset.view === view);
      d.classList.toggle('locked', !hasLyrics);
    }
    if (!overlay.hidden) wakeModeDots(500);

    window.requestAnimationFrame(() => {
      if (overlay.hidden) return;
      if (viewChanged) overlayLyrics?.relayout();
      else syncLyricsPane();
    });
  };

  resetToSplitHook = () => {
    savedView = 'split';
    applySavedView(false);
  };

  cancelModeFlipHook = () => {
    if (flipTimer !== 0) {
      window.clearTimeout(flipTimer);
      flipTimer = 0;
      ++flipGen;
    }
    if (lyricsPane !== null) {
      lyricsPane.style.transition = '';
      lyricsPane.style.opacity = '';
      lyricsPane.style.transform = '';
    }
    overlay.classList.remove('mode-fading-art');
  };

  currentTrackArtHook = () => {
    if (current === null || current.artFile === null) return null;
    return current.artFile.startsWith('data:')
      ? current.artFile
      : `media://local/${encodeURIComponent(current.artFile)}`;
  };

  const attachModeHotkeys = (): void => {
    const order: NowPlayingView[] = ['split', 'lyrics'];
    document.addEventListener('keydown', (e) => {
      if (!isOverlayOpen() || searchRoomSurface.isOpen()) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (!hasLyrics) return;
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const currentView: NowPlayingView = savedView === 'lyrics' ? 'lyrics' : 'split';
        const at = order.indexOf(currentView);
        const next = order[(at + dir + order.length) % order.length];
        if (next === undefined) return;
        savedView = next;
        applySavedView(true);
        e.preventDefault();
        return;
      }
      const lyricView = hasLyrics && (savedView === 'split' || savedView === 'lyrics');
      if (!lyricView) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const moved = overlayLyrics?.moveSelection(e.key === 'ArrowDown' ? 1 : -1) ?? false;
        if (moved) e.preventDefault();
        return;
      }
      if (e.key === 'Enter') {
        const sought = overlayLyrics?.seekSelection() ?? false;
        if (sought) e.preventDefault();
      }
    });
  };
  attachModeHotkeys();

  const cycleFocus = (): void => {
    if (!hasLyrics) {
      artHost.classList.remove('reject-shake');
      void artHost.offsetWidth;
      artHost.classList.add('reject-shake');
      window.setTimeout(() => artHost.classList.remove('reject-shake'), 340);
      return;
    }
    savedView = savedView === 'lyrics' ? 'split' : 'lyrics';
    applySavedView(true);
  };

  artHost.addEventListener('click', cycleFocus);
  titleEl.addEventListener('click', cycleFocus);

  const render = (): void => {
    if (current !== null && current.artFile !== null) {
      const src = current.artFile.startsWith('data:') ? current.artFile : `media://local/${encodeURIComponent(current.artFile)}`;
      const img = document.createElement('img');
      img.className = 'overlay-img';
      img.alt = '';
      img.decoding = 'async';
      img.src = src;
      artHost.replaceChildren(img);
      artHost.classList.add('has-art');
    } else {
      artHost.innerHTML = ICON_SIGIL;
      artHost.classList.remove('has-art');
    }
    const displayArtist = current !== null ? primaryOf(current) ?? '' : '';
    noLyricsTitle.textContent = current?.title ?? '';
    noLyricsArtist.textContent = displayArtist;
    noLyricsArtist.hidden = current === null || displayArtist === '';
    const albumText = current?.album ?? '';
    const yearText = current?.year != null ? String(current.year) : '';
    const albumLine = albumText !== '' && yearText !== '' ? `${albumText} · ${yearText}` : albumText || yearText;
    noLyricsAlbum.textContent = albumLine;
    noLyricsAlbum.hidden = albumLine === '';
    titleEl.replaceChildren();
    if (current !== null) {
      if (displayArtist !== '') {
        const artistSpan = document.createElement('span');
        artistSpan.className = 'ov-line-artist';
        artistSpan.textContent = displayArtist;
        const dash = document.createElement('span');
        dash.className = 'ov-line-dash';
        dash.textContent = ' — ';
        titleEl.append(artistSpan, dash);
      }
      const songSpan = document.createElement('span');
      songSpan.className = 'ov-line-song';
      songSpan.textContent = current.title;
      titleEl.append(songSpan);
    }
  };

  appBus.on('track-selected', ({ track }) => {
    current = track;
    hasLyrics = false;
    applySavedView();
    applyPalette(overlay, track.palette ?? fallbackPalette(track.id));
    applyLyricsInk(overlay, track.palette, track.paletteWeights);
    overlayLyrics?.setTrack(track);
    render();
  });

  savedView = 'split';
  applySavedView(false);
}

export function isOverlayOpen(): boolean {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  return overlay !== null && !overlay.hidden && !overlayClosing;
}

export function isOverlayClosing(): boolean {
  return overlayClosing;
}

export function isOverlayLyricsMode(): boolean {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  return overlay !== null && overlay.classList.contains('lyrics-mode');
}

let summonReturnTimer = 0;

export function setOverlaySummonHandoff(on: boolean): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  if (summonReturnTimer !== 0) {
    window.clearTimeout(summonReturnTimer);
    summonReturnTimer = 0;
  }
  if (overlay === null) return;
  if (on) {
    overlay.classList.remove('summon-handoff-return');
    overlay.classList.add('summon-handoff', 'summon-handoff-chrome');
  } else {
    overlay.classList.remove('summon-handoff', 'summon-handoff-chrome', 'summon-handoff-return');
  }
}

export function revealOverlayFromSummonHandoff(): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  if (overlay === null || overlay.hidden || overlayClosing) return;
  if (summonReturnTimer !== 0) {
    window.clearTimeout(summonReturnTimer);
    summonReturnTimer = 0;
  }
  overlay.classList.add('summon-handoff-return');
  overlay.classList.remove('summon-handoff-chrome');
  summonReturnTimer = window.setTimeout(() => {
    summonReturnTimer = 0;
    overlay.classList.remove('summon-handoff-return');
  }, 260);
}

export function closeNowPlayingInstant(): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  if (overlay === null || (overlay.hidden && !overlayClosing)) return;
  ++slideGen;
  if (closeTimer !== 0) {
    window.clearTimeout(closeTimer);
    closeTimer = 0;
  }
  if (handoffTimer !== 0) {
    window.clearTimeout(handoffTimer);
    handoffTimer = 0;
  }
  if (searchHandoffPending) {
    searchHandoffPending = false;
    searchRoomSurface.setHandoff(false);
  }
  if (revealTimer !== 0) {
    window.clearTimeout(revealTimer);
    revealTimer = 0;
  }
  if (summonReturnTimer !== 0) {
    window.clearTimeout(summonReturnTimer);
    summonReturnTimer = 0;
  }
  cancelModeFlipHook?.();
  overlayClosing = false;
  uiTheme.setFullscreenLock(false);
  overlay.hidden = true;
  document.body.classList.remove('overlay-open', 'overlay-layer');
  clearOverlayRoomSettled();
  overlay.classList.remove(
    'open',
    'from-artist',
    'to-artist',
    'artist-slide',
    'from-shelf',
    'to-shelf',
    'shelf-slide',
    'from-queue',
    'to-queue',
    'queue-handoff',
    'lyrics-exit',
    'mode-fading-art',
    'summon-handoff',
    'summon-handoff-chrome',
    'summon-handoff-return',
  );
  clearHandoffLayers();
  if (queueRiverSurface.isOpen()) queueRiverSurface.setHandoff(false);
  else clearAllLeftRoomHandoffs();
  shelfSurface.setOverlayHandoff(false);
  appBus.emit('expanse-visibility', { open: false });
}

export function openNowPlaying(): void {
  setOverlay(true);
}

export function closeNowPlaying(): void {
  setOverlay(false);
}

export function toggleNowPlaying(): void {
  if (isOverlayOpen()) closeNowPlaying();
  else openNowPlaying();
}

interface HandoffFace {
  artUrl: string | null;
  initial: string;
  icon?: string;
}

const clearHandoffLayers = (): void => {
  const host = document.getElementById('overlay-sigil');
  if (host === null) return;
  host.querySelector('.overlay-handoff-face')?.remove();
  host.querySelector('.overlay-shelf-shadow')?.remove();
  host.querySelector('.overlay-shelf-bloom')?.remove();
};

const baseArtUrl = (url: string | null): string | null => {
  if (url === null) return null;
  const q = url.indexOf('?');
  return q >= 0 ? url.slice(0, q) : url;
};

const mountHandoffFace = (
  face: HandoffFace,
  songArtUrl: string | null,
  startOpaque: boolean,
): HTMLDivElement | null => {
  const host = document.getElementById('overlay-sigil');
  if (host === null) return null;
  host.querySelector('.overlay-handoff-face')?.remove();
  if (face.artUrl !== null && baseArtUrl(face.artUrl) === baseArtUrl(songArtUrl)) return null;
  const cover = document.createElement('div');
  cover.className = startOpaque ? 'overlay-handoff-face solid' : 'overlay-handoff-face';
  if (face.artUrl !== null) {
    const img = document.createElement('img');
    img.src = face.artUrl;
    img.alt = '';
    cover.append(img);
  } else if (face.icon !== undefined) {
    const icon = document.createElement('span');
    icon.className = 'overlay-handoff-icon';
    icon.innerHTML = face.icon;
    cover.append(icon);
  } else {
    const init = document.createElement('span');
    init.className = 'overlay-handoff-initial';
    init.textContent = face.initial;
    cover.append(init);
  }
  host.append(cover);
  return cover;
};

const mountShelfFrame = (
  ring: string,
  glow: string,
  startOpaque: boolean,
): { shadow: HTMLDivElement; bloom: HTMLDivElement } | null => {
  const host = document.getElementById('overlay-sigil');
  if (host === null) return null;
  host.querySelector('.overlay-shelf-shadow')?.remove();
  host.querySelector('.overlay-shelf-bloom')?.remove();
  const shadow = document.createElement('div');
  shadow.className = startOpaque ? 'overlay-shelf-shadow solid' : 'overlay-shelf-shadow';
  const bloom = document.createElement('div');
  bloom.className = startOpaque ? 'overlay-shelf-bloom solid' : 'overlay-shelf-bloom';
  bloom.style.boxShadow = `0 0 0 1px ${ring}, 0 0 34px ${glow}`;
  host.append(shadow, bloom);
  return { shadow, bloom };
};

function setOverlay(open: boolean): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  if (!overlay) return;
  if (document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
  }
  const noMotion = document.documentElement.classList.contains('no-motion');

  if (open) {
    if (closeTimer !== 0) {
      window.clearTimeout(closeTimer);
      closeTimer = 0;
    }
    if (handoffTimer !== 0) {
      window.clearTimeout(handoffTimer);
      handoffTimer = 0;
    }
    if (revealTimer !== 0) {
      window.clearTimeout(revealTimer);
      revealTimer = 0;
    }
    if (settleOverlayTimer !== 0) {
      window.clearTimeout(settleOverlayTimer);
      settleOverlayTimer = 0;
    }
    overlayClosing = false;
    resetToSplitHook?.();

    const fromQueue = queueRiverSurface.isOpen() && !noMotion;
    const leftRoom = !fromQueue && !noMotion ? activeLeftRoom() : null;
    const fromArtist = leftRoom !== null;
    const fromSearch = !fromQueue && !fromArtist && searchRoomSurface.hasVisibleFace() && !noMotion;
    const shelfFace = !fromQueue && !fromArtist && !fromSearch && !noMotion && shelfSurface.isActiveAtRest() ? shelfSurface.centerFace() : null;
    const fromShelf = shelfFace !== null;

    clearHandoffLayers();
    overlay.classList.remove(
      'to-artist',
      'from-artist',
      'artist-slide',
      'to-shelf',
      'from-shelf',
      'shelf-slide',
      'queue-handoff',
      'from-queue',
      'to-queue',
      'lyrics-exit',
      'mode-fading-art',
    );

    if (fromQueue || fromArtist || fromSearch || shelfFace !== null) {
      const songArt = currentTrackArtHook?.() ?? null;
      const fromRightRoom = fromQueue || leftRoom?.isLevel2?.() === true;
      const slideClass = fromRightRoom ? 'queue-handoff' : fromArtist || fromSearch ? 'artist-slide' : 'shelf-slide';
      const fromClass = fromRightRoom ? 'from-queue' : fromArtist || fromSearch ? 'from-artist' : 'from-shelf';
      const coverFace: HandoffFace = fromQueue
        ? queueRiverSurface.activeFace()
        : leftRoom !== null
          ? leftRoom.activeFace()
          : fromSearch
            ? searchRoomSurface.activeFace()
            : { artUrl: shelfFace!.artUrl, initial: shelfFace!.initial, icon: shelfFace!.icon };
      if (leftRoom !== null) leftRoom.setHandoff(true);
      else if (fromSearch) {
        searchHandoffPending = true;
        searchRoomSurface.setHandoffChrome(true);
      }
      else if (!fromQueue) shelfSurface.setOverlayHandoff(true);

      const cover = mountHandoffFace(coverFace, songArt, true);
      const frame = shelfFace !== null ? mountShelfFrame(shelfFace.ring, shelfFace.glow, true) : null;

      overlay.classList.add(slideClass, fromClass);
      overlay.hidden = false;
      document.body.classList.add('overlay-open', 'overlay-layer');
      uiTheme.setFullscreenLock(true);
      appBus.emit('expanse-visibility', { open: true });

      const myGen = ++slideGen;
      const startSlide = (): void => {
        if (myGen !== slideGen) return;
        void overlay.offsetWidth;
        requestAnimationFrame(() => {
          if (myGen !== slideGen) return;
          void overlay.offsetWidth;
          requestAnimationFrame(() => {
            if (myGen !== slideGen) return;
            if (fromQueue) queueRiverSurface.setHandoff(true);
            else if (fromSearch) searchRoomSurface.setHandoff(true);
            overlay.classList.add('open');
            overlay.classList.remove(fromClass);
            if (cover !== null) cover.classList.remove('solid');
            if (frame !== null) {
              frame.shadow.classList.remove('solid');
              frame.bloom.classList.remove('solid');
            }
            lyricsSyncHook?.();
          });
        });
        handoffTimer = window.setTimeout(() => {
          handoffTimer = 0;
          if (myGen !== slideGen) return;
          overlay.classList.remove(slideClass);
          clearHandoffLayers();
          if (fromSearch) {
            searchHandoffPending = false;
            searchRoomSurface.setHandoff(false);
          }
          if (!overlay.hidden && !overlayClosing) {
            document.body.classList.add('room-settled');
          }
        }, 500);
      };

      const sigilImg = fromSearch || fromRightRoom ? document.querySelector<HTMLImageElement>('#overlay-sigil img') : null;
      if (sigilImg !== null && !sigilImg.complete && typeof sigilImg.decode === 'function') {
        let kicked = false;
        const kick = (): void => {
          if (kicked) return;
          kicked = true;
          startSlide();
        };
        const fb = window.setTimeout(kick, 70);
        void sigilImg.decode().then(
          () => {
            window.clearTimeout(fb);
            kick();
          },
          () => {
            window.clearTimeout(fb);
            kick();
          },
        );
      } else {
        startSlide();
      }
      return;
    }

    if (searchRoomSurface.isOpen()) searchRoomSurface.closeInstant();

    ++slideGen;
    overlay.hidden = false;
    document.body.classList.add('overlay-open', 'overlay-layer');
    uiTheme.setFullscreenLock(true);
    requestAnimationFrame(() => overlay.classList.add('open'));
    appBus.emit('expanse-visibility', { open: true });
    requestAnimationFrame(() => lyricsSyncHook?.());
    if (noMotion) {
      document.body.classList.add('room-settled');
    } else {
      settleOverlayTimer = window.setTimeout(() => {
        settleOverlayTimer = 0;
        if (!overlay.hidden && !overlayClosing) {
          document.body.classList.add('room-settled');
        }
      }, 450);
    }
    return;
  }

  if (overlay.hidden || overlayClosing) return;
  if (handoffTimer !== 0) {
    window.clearTimeout(handoffTimer);
    handoffTimer = 0;
  }
  if (searchHandoffPending) {
    searchHandoffPending = false;
    searchRoomSurface.setHandoff(false);
  }
  if (revealTimer !== 0) {
    window.clearTimeout(revealTimer);
    revealTimer = 0;
  }
  const myGen = ++slideGen;
  overlayClosing = true;
  clearOverlayRoomSettled();
  cancelModeFlipHook?.();
  const inSplit = !overlay.classList.contains('lyrics-mode');
  const inLyricsOnly = !inSplit;
  if (!inLyricsOnly || noMotion) {
    document.body.classList.remove('overlay-open');
  }
  uiTheme.setFullscreenLock(false);
  appBus.emit('expanse-visibility', { open: false });

  const toQueue = queueRiverSurface.isOpen() && inSplit && !noMotion;
  const leftRoom = !toQueue && inSplit && !noMotion ? activeLeftRoom() : null;
  const toArtist = leftRoom !== null;
  const toRoom = toQueue || toArtist;
  const shelfFace =
    !toRoom && !queueRiverSurface.isOpen() && activeLeftRoom() === null && inSplit && !noMotion && shelfSurface.isActiveAtRest()
      ? shelfSurface.centerFace()
      : null;
  const toShelf = shelfFace !== null;

  if (toRoom || shelfFace !== null) {
    if (toShelf) shelfSurface.setOverlayHandoff(true);
    const songArt = currentTrackArtHook?.() ?? null;
    const toRightRoom = toQueue || leftRoom?.isLevel2?.() === true;
    const slideClass = toRightRoom ? 'queue-handoff' : toArtist ? 'artist-slide' : 'shelf-slide';
    const toClass = toRightRoom ? 'to-queue' : toArtist ? 'to-artist' : 'to-shelf';
    const coverFace: HandoffFace = toQueue
      ? queueRiverSurface.activeFace()
      : leftRoom !== null
        ? leftRoom.activeFace()
        : { artUrl: shelfFace!.artUrl, initial: shelfFace!.initial, icon: shelfFace!.icon };
    const cover = mountHandoffFace(coverFace, songArt, false);
    const frame = shelfFace !== null ? mountShelfFrame(shelfFace.ring, shelfFace.glow, false) : null;
    overlay.classList.remove(
      'from-artist',
      'from-shelf',
      'artist-slide',
      'shelf-slide',
      'queue-handoff',
      'from-queue',
      'to-queue',
    );
    overlay.classList.add(slideClass);
    void overlay.offsetWidth;
    overlay.classList.remove('open');
    overlay.classList.add(toClass);
    if (cover !== null) cover.classList.add('solid');
    if (frame !== null) {
      frame.shadow.classList.add('solid');
      frame.bloom.classList.add('solid');
    }
    if (toShelf) {
      revealTimer = window.setTimeout(() => {
        revealTimer = 0;
        if (myGen !== slideGen) return;
        shelfSurface.revealInstruments();
      }, 150);
    } else if (toQueue) {
      revealTimer = window.setTimeout(() => {
        revealTimer = 0;
        if (myGen !== slideGen) return;
        queueRiverSurface.revealFromHandoff();
      }, 120);
    } else if (leftRoom !== null) {
      revealTimer = window.setTimeout(() => {
        revealTimer = 0;
        if (myGen !== slideGen) return;
        leftRoom.revealFromHandoff();
      }, toRightRoom ? 120 : 150);
    }
    closeTimer = window.setTimeout(() => {
      closeTimer = 0;
      if (myGen !== slideGen) return;
      overlayClosing = false;
      overlay.hidden = true;
      document.body.classList.remove('overlay-layer');
      overlay.classList.remove(
        toClass,
        slideClass,
        'from-artist',
        'from-shelf',
        'from-queue',
        'to-queue',
        'queue-handoff',
        'open',
      );
      clearHandoffLayers();
      if (toQueue) queueRiverSurface.setHandoff(false);
      else if (leftRoom !== null) leftRoom.setHandoff(false);
      else shelfSurface.setOverlayHandoff(false);
      appBus.emit('expanse-closed', {});
    }, toQueue ? 360 : 450);
    return;
  }

  if (inLyricsOnly && !noMotion) {
    overlay.classList.remove(
      'from-artist',
      'to-artist',
      'artist-slide',
      'from-shelf',
      'to-shelf',
      'shelf-slide',
      'queue-handoff',
      'from-queue',
      'to-queue',
      'mode-fading-art',
    );
    void overlay.offsetWidth;
    overlay.classList.add('lyrics-exit');
    const queueOpen = queueRiverSurface.isOpen();
    const leftRoomUnder = !queueOpen ? activeLeftRoom() : null;
    const backToShelf = !queueOpen && leftRoomUnder === null && !searchRoomSurface.isOpen();
    revealTimer = window.setTimeout(() => {
      revealTimer = 0;
      if (myGen !== slideGen) return;
      document.body.classList.remove('overlay-open');
      if (queueOpen) queueRiverSurface.setHandoff(false);
      else if (leftRoomUnder !== null) leftRoomUnder.setHandoff(false);
      else if (backToShelf) shelfSurface.setOverlayHandoff(false);
    }, 115);
    closeTimer = window.setTimeout(() => {
      closeTimer = 0;
      if (myGen !== slideGen) return;
      overlayClosing = false;
      overlay.hidden = true;
      document.body.classList.remove('overlay-open', 'overlay-layer');
      overlay.classList.remove(
        'lyrics-exit',
        'open',
        'from-artist',
        'to-artist',
        'artist-slide',
        'from-shelf',
        'to-shelf',
        'shelf-slide',
        'queue-handoff',
        'from-queue',
        'to-queue',
        'mode-fading-art',
      );
      clearHandoffLayers();
      if (queueOpen) queueRiverSurface.setHandoff(false);
      else if (leftRoomUnder !== null) leftRoomUnder.setHandoff(false);
      else if (backToShelf) shelfSurface.setOverlayHandoff(false);
      appBus.emit('expanse-closed', {});
    }, 430);
    return;
  }

  if (queueRiverSurface.isOpen()) queueRiverSurface.setHandoff(false);
  else clearAllLeftRoomHandoffs();
  if (!queueRiverSurface.isOpen() && activeLeftRoom() === null && !searchRoomSurface.isOpen()) {
    shelfSurface.setOverlayHandoff(false);
  }
  overlay.classList.remove(
    'open',
    'from-artist',
    'to-artist',
    'artist-slide',
    'from-shelf',
    'to-shelf',
    'shelf-slide',
    'queue-handoff',
    'from-queue',
    'to-queue',
    'lyrics-exit',
    'mode-fading-art',
  );
  clearHandoffLayers();
  const finishPlain = (): void => {
    closeTimer = 0;
    if (myGen !== slideGen) return;
    overlayClosing = false;
    overlay.hidden = true;
    document.body.classList.remove('overlay-layer');
    appBus.emit('expanse-closed', {});
  };
  if (noMotion) finishPlain();
  else closeTimer = window.setTimeout(finishPlain, 280);
}
