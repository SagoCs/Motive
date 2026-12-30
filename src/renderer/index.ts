import './styles/fonts.css';

import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/artistRoom.css';
import './styles/searchRoom.css';
import './styles/queueRoom.css';
import './styles/settingsRoom.css';

import { player } from './core/player';
import { appBus } from './core/appBus';
import type { IndexedTrack } from '../shared/types';
import { libraryStore } from './core/libraryStore';
import { applyHoverPromptsFlag, applyMotionFlags } from './core/fx';
import { fatal } from './core/dom';
import { mark } from './core/bootMarks';
import { initBrowser } from './ui/browser';
import { initOverlay } from './ui/overlay';
import { initSettingsPanel } from './ui/settings';
import { createTransport } from './ui/transport';
import { initWindowControls } from './ui/windowControls';
import { initShelfSurface } from './ui/shelfSurface';
import { initArtistRiverSurface } from './ui/artistRiverSurface';
import { initSongsRoomSurface } from './ui/songsRoomSurface';
import { initSearchRoomSurface } from './ui/searchRoomSurface';
import { initPlaylistRiverSurface } from './ui/playlistRiverSurface';
import { initMostPlayedRiverSurface } from './ui/mostPlayedRiverSurface';
import { initQueueRiverSurface } from './ui/queueRiverSurface';
import { initWorldBack } from './ui/worldBack';
import './core/songActions';
import { playCounts } from './core/playCounts';
import { playlistsStore } from './core/playlistsStore';

window.addEventListener('error', (e) => {
  fatal(`Uncaught: ${e.message}`);
});
window.addEventListener('unhandledrejection', (e) => {
  fatal(`Rejected promise: ${String(e.reason)}`);
});

function boot(): void {
  mark('boot-start');
  if (!window.mr) {
    fatal('Bridge unavailable — preload script failed to run.');
    return;
  }

  void player;
  void playlistsStore.load();
  void playCounts.load();

  initOverlay();
  initSettingsPanel();
  initWindowControls();
  initShelfSurface();
  initArtistRiverSurface();
  initSongsRoomSurface();
  initSearchRoomSurface();
  initPlaylistRiverSurface();
  initMostPlayedRiverSurface();
  initQueueRiverSurface();
  initWorldBack();

  const transportHost = document.getElementById('transport-host');
  if (transportHost !== null) createTransport(transportHost);
  initBrowser();
  mark('mounted');

  void window.mr.getSettings().then((s) => {
    applyMotionFlags(s);
    applyHoverPromptsFlag(s.hoverPrompts);
    player.setVolume(typeof s.volume === 'number' ? Math.min(1, Math.max(0, s.volume)) : 1);
    player.setLoopMode(s.loopMode === 'forever' ? 'forever' : 'off');
  });

  appBus.on('track-selected', ({ track }) => {
    document.title = track.artist !== null
      ? `${track.title} - ${track.artist} · Motive`
      : `${track.title} · Motive`;
  });

  let lastSessionSave = 0;
  let lastSavedPosition = -1;
  let lastSavedTrackId: string | null = null;
  let restoringSession = false;
  const saveSession = (position: number): void => {
    if (restoringSession || player.currentTrack === null) return;
    lastSessionSave = Date.now();
    lastSavedPosition = position;
    lastSavedTrackId = player.currentTrack.id;
    void window.mr.storageSet('session:v2', {
      paths: player.queueTracks.map((t) => t.absPath),
      index: player.queueIndexAt,
      position,
    });
  };
  player.bus.on('trackChanged', () => saveSession(player.currentTime));
  player.bus.on('state', () => saveSession(player.currentTime));
  player.bus.on('tick', ({ time }) => {
    if (restoringSession || player.currentTrack === null) return;
    if (!player.playing && Math.abs(time - lastSavedPosition) < 0.5 && player.currentTrack.id === lastSavedTrackId) {
      return;
    }
    const now = Date.now();
    const interval = player.playing ? 10000 : 1500;
    if (now - lastSessionSave < interval) return;
    saveSession(time);
  });
  window.addEventListener('beforeunload', () => {
    if (player.currentTrack === null) return;
    if (
      !player.playing &&
      Math.abs(player.currentTime - lastSavedPosition) < 0.5 &&
      player.currentTrack.id === lastSavedTrackId
    ) {
      return;
    }
    saveSession(player.currentTime);
  });

  let sessionRestored = false;
  const savedSession = window.mr.storageGet('session:v2');
  void window.mr.listTracks().then((result) => {
    mark('library-read');
    libraryStore.set(result);
    if (!sessionRestored && result.ok && result.tracks.length > 0) {
      sessionRestored = true;
      void savedSession
        .then((raw) => {
          mark('session-read');
          const saved = raw as { paths?: string[]; index?: number; position?: number } | null | undefined;
          if (saved != null && Array.isArray(saved.paths) && saved.paths.length > 0) {
            const byPath = new Map(result.tracks.map((t) => [t.absPath, t]));
            const queue: IndexedTrack[] = [];
            const seen = new Set<string>();
            let index = -1;
            saved.paths.forEach((p, i) => {
              const t = byPath.get(p);
              if (t === undefined || seen.has(p)) return;
              seen.add(p);
              if (i === saved.index) index = queue.length;
              queue.push(t);
            });
            if (queue.length === 0) return;
            if (index < 0) index = Math.min(Math.max(saved.index ?? 0, 0), queue.length - 1);
            const restoredPos = Math.max(0, saved.position ?? 0);
            restoringSession = true;
            player.restoreContext(queue, index, restoredPos);
            restoringSession = false;
            lastSavedPosition = restoredPos;
            lastSavedTrackId = queue[index]?.id ?? null;
            mark('context-restored');
            return;
          }
          return window.mr.storageGet('session:v1').then((legacy) => {
            const savedLegacy = legacy as { paths?: string[]; index?: number; position?: number } | null | undefined;
            if (savedLegacy == null || !Array.isArray(savedLegacy.paths)) return;
            const legacyIndex = Math.min(Math.max(savedLegacy.index ?? 0, 0), savedLegacy.paths.length - 1);
            const resumePath = savedLegacy.paths[legacyIndex];
            if (typeof resumePath !== 'string') return;
            const track = result.tracks.find((t) => t.absPath === resumePath);
            if (track === undefined) return;
            const restoredPos = Math.max(0, savedLegacy.position ?? 0);
            restoringSession = true;
            player.restoreContext([track], 0, restoredPos);
            restoringSession = false;
            lastSavedPosition = restoredPos;
            lastSavedTrackId = track.id;
          });
        })
        .then(() => {
          mark('session-done');
          appBus.emit('session-restored', {});
        });
    } else {
      mark('session-done');
      appBus.emit('session-restored', {});
    }
  });
  window.mr.onLibraryIndexed((result) => {
    libraryStore.set(result);
  });
  (window as unknown as Record<string, unknown>).__library = {
    result: () => libraryStore.result,
  };

  const veil = document.getElementById('veil');
  let veilLifted = false;
  let veilTimer = 0;
  const liftVeil = (): void => {
    if (veilLifted) return;
    veilLifted = true;
    if (veilTimer !== 0) {
      window.clearTimeout(veilTimer);
      veilTimer = 0;
    }
    mark('veil-lift');
    if (veil === null) return;
    veil.classList.add('lifted');
    window.setTimeout(() => {
      veil.remove();
    }, 1150);
  };
  appBus.on('session-restored', liftVeil);
  veilTimer = window.setTimeout(liftVeil, 600);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
