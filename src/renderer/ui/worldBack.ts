import { appBus, armFastExit, consumeFastExit } from '../core/appBus';
import { ICON_BACK } from './icons';
import { artistRiverSurface } from './artistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import { playlistRiverSurface } from './playlistRiverSurface';
import { searchRoomSurface } from './searchRoomSurface';
import { songsRoomSurface } from './songsRoomSurface';
import { closeNowPlaying, isOverlayClosing, isOverlayOpen } from './overlay';
import { queueRiverSurface } from './queueRiverSurface';
import { settingsWorld } from './settingsRoomSurface';

let btn: HTMLButtonElement | null = null;
let artistVisible = false;
let playlistVisible = false;
let mostPlayedVisible = false;
let songsVisible = false;
let searchVisible = false;
let queueVisible = false;
let overlayVisible = false;
let settingsVisible = false;
let bufferedBack = false;

export function bufferBack(): void {
  bufferedBack = true;
}

export function clearBufferedBack(): void {
  bufferedBack = false;
}

const flushBufferedBack = (): void => {
  if (!bufferedBack) return;
  bufferedBack = false;
  if (settingsWorld.isOpen() || searchRoomSurface.isOpen() || isOverlayClosing()) return;
  armFastExit();
  try {
    if (isOverlayOpen()) {
      closeNowPlaying();
      return;
    }
    if (queueRiverSurface.isOpen()) {
      queueRiverSurface.close();
      return;
    }
    if (playlistRiverSurface.isOpen()) {
      playlistRiverSurface.close();
      return;
    }
    if (mostPlayedRiverSurface.isOpen()) {
      mostPlayedRiverSurface.close();
      return;
    }
    if (songsRoomSurface.isOpen()) {
      songsRoomSurface.back();
      return;
    }
    if (artistRiverSurface.isOpen()) {
      artistRiverSurface.back();
    }
  } finally {
    consumeFastExit();
  }
};

const mark = (view: 'room' | 'overlay'): void => {
  if (btn === null) return;
  btn.dataset.view = view;
};

const sync = (): void => {
  if (btn === null) return;
  const roomVisible = artistVisible || playlistVisible || mostPlayedVisible || songsVisible || searchVisible || queueVisible || settingsVisible;
  const wanted = roomVisible || overlayVisible;
  btn.classList.toggle('on', wanted);
};

export function initWorldBack(): void {
  if (btn !== null) return;
  const b = document.createElement('button');
  b.type = 'button';
  b.id = 'world-back';
  b.className = 'no-drag';
  b.dataset.view = 'room';
  b.setAttribute('aria-label', 'Back');
  b.innerHTML = ICON_BACK;
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    b.blur();
    if (settingsWorld.isOpen()) {
      settingsWorld.back();
      return;
    }
    if (searchRoomSurface.isOpen()) {
      if (searchRoomSurface.isClosing()) bufferBack();
      else searchRoomSurface.close();
      return;
    }
    if (isOverlayOpen()) {
      closeNowPlaying();
      return;
    }
    if (isOverlayClosing()) {
      bufferBack();
      return;
    }
    if (queueRiverSurface.isOpen()) {
      if (queueRiverSurface.isClosing()) bufferBack();
      else queueRiverSurface.close();
      return;
    }
    if (songsRoomSurface.isOpen()) {
      songsRoomSurface.back();
      return;
    }
    if (playlistRiverSurface.isOpen()) {
      playlistRiverSurface.close();
      return;
    }
    if (mostPlayedRiverSurface.isOpen()) {
      mostPlayedRiverSurface.close();
      return;
    }
    artistRiverSurface.back();
  });
  document.body.append(b);
  btn = b;
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!bufferedBack) return;
      const target = e.target;
      if (target instanceof Node && b.contains(target)) return;
      bufferedBack = false;
    },
    true,
  );
  appBus.on('artist-river-opened', () => {
    artistVisible = true;
    mark('room');
    sync();
  });
  appBus.on('artist-river-closing', () => {
    artistVisible = false;
    sync();
  });
  appBus.on('artist-river-closed', () => {
    artistVisible = false;
    sync();
  });
  appBus.on('playlist-river-opened', () => {
    playlistVisible = true;
    mark('room');
    sync();
  });
  appBus.on('playlist-river-closing', () => {
    playlistVisible = false;
    sync();
  });
  appBus.on('playlist-river-closed', () => {
    playlistVisible = false;
    sync();
  });
  appBus.on('most-played-opened', () => {
    mostPlayedVisible = true;
    mark('room');
    sync();
  });
  appBus.on('most-played-closing', () => {
    mostPlayedVisible = false;
    sync();
  });
  appBus.on('most-played-closed', () => {
    mostPlayedVisible = false;
    sync();
  });
  appBus.on('songs-room-opened', () => {
    songsVisible = true;
    mark('room');
    sync();
  });
  appBus.on('songs-room-closing', () => {
    songsVisible = false;
    sync();
  });
  appBus.on('songs-room-closed', () => {
    songsVisible = false;
    sync();
  });
  appBus.on('search-room-opened', () => {
    searchVisible = true;
    bufferedBack = false;
    mark('room');
    sync();
  });
  appBus.on('search-room-closing', () => {
    searchVisible = false;
    sync();
  });
  appBus.on('search-room-closed', () => {
    searchVisible = false;
    sync();
    flushBufferedBack();
  });
  appBus.on('expanse-visibility', ({ open }) => {
    overlayVisible = open;
    if (open) {
      bufferedBack = false;
      mark('overlay');
    }
    sync();
  });
  appBus.on('expanse-closed', () => {
    flushBufferedBack();
  });
  appBus.on('queue-river-opened', () => {
    queueVisible = true;
    bufferedBack = false;
    mark('room');
    sync();
  });
  appBus.on('queue-river-closing', () => {
    queueVisible = false;
    sync();
  });
  appBus.on('queue-river-closed', () => {
    queueVisible = false;
    sync();
    flushBufferedBack();
  });
  appBus.on('settings-visibility', ({ open }) => {
    settingsVisible = open;
    if (open) {
      bufferedBack = false;
      mark('room');
    }
    sync();
  });
  appBus.on('settings-closing', () => {
    settingsVisible = false;
    sync();
  });
  sync();
}
