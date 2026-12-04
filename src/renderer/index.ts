import '@fontsource/sora/300.css';
import '@fontsource/sora/400.css';
import '@fontsource/sora/600.css';
import '@fontsource/ibm-plex-mono/400.css';

import './styles/tokens.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/riverV2.css';
import './styles/settingsWorld.css';
import './styles/songMenu.css';
import './styles/show.css';
import './styles/vault.css';

import { player } from './core/player';
import { appBus } from './core/appBus';
import type { IndexedTrack } from '../shared/types';
import { libraryStore } from './core/libraryStore';
import { applyBezelStarsFlag, applyHoverPromptsFlag, applyMotionFlags, applyLyricSize, applyTimelineLyricsFlag, applyTimelineLyricSize } from './core/fx';
import { enqueueIdle } from './core/peakAnalyzer';
import { lantern } from './core/lantern';
import { fatal } from './core/dom';
import { mark } from './core/bootMarks';
import { initBrowser } from './ui/browser';
import { initDropTarget } from './ui/dropTarget';
import { initOverlay } from './ui/overlay';
import { mountQuietWave } from './ui/horizonWave';
import { initSettingsPanel, applyLyricsLayout } from './ui/settings';
import { createTransport } from './ui/transport';
import { initWindowControls } from './ui/windowControls';
import { initShelfSurface } from './ui/shelfSurface';
import { initArtistRiverSurface } from './ui/artistRiverSurface';
import { initPlaylistRiverSurface } from './ui/playlistRiverSurface';
import { initMostPlayedRiverSurface } from './ui/mostPlayedRiverSurface';
import { initQueueRiverSurface } from './ui/queueRiverSurface';
import { initAllArtistsSurface } from './ui/allArtistsSurface';
import { initWelcome, welcomeHoldsVeil } from './ui/tutorial';
import { initTour } from './ui/tour';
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
  mountQuietWave();
  initSettingsPanel(() => {});
  initWindowControls();
  window.mr.onWindowState(({ fullscreen }) => {
    document.getElementById('topbar')?.classList.toggle('window-drag', !fullscreen);
  });
  lantern.init();
  initShelfSurface();
  initArtistRiverSurface();
  initPlaylistRiverSurface();
  initMostPlayedRiverSurface();
  initQueueRiverSurface();
  initAllArtistsSurface();

  const transportHost = document.getElementById('transport-host');
  const transport = transportHost !== null ? createTransport(transportHost) : null;
  initBrowser((text, upcoming) => transport?.setCompactLyric(text, upcoming));
  initDropTarget();
  initTour();
  initWelcome(() => liftVeil);
  mark('mounted');

  const rootInfo = document.querySelector<HTMLDivElement>('#root-info');

  void window.mr.getSettings().then((s) => {
    applyMotionFlags(s);
    applyLyricSize(s.lyricSize);
    applyTimelineLyricSize(s.timelineLyricSize);
    applyTimelineLyricsFlag(s.timelineLyrics);
    applyHoverPromptsFlag(s.hoverPrompts);
    applyBezelStarsFlag(s.bezelStars);
    applyLyricsLayout(s.lyricAlign, s.lyricPane);
    player.setVolume(typeof s.volume === 'number' ? Math.min(1, Math.max(0, s.volume)) : 1);
    player.setLoopMode(s.loopMode === 'forever' ? 'forever' : 'off');
  });

  appBus.on('track-selected', ({ track }) => {
    document.title = track.artist !== null
      ? `${track.title} - ${track.artist} · Motive`
      : `${track.title} · Motive`;
  });

  let lastSessionSave = 0;
  const saveSession = (position: number): void => {
    if (player.currentTrack === null) return;
    void window.mr.storageSet('session:v2', {
      paths: player.queueTracks.map((t) => t.absPath),
      index: player.queueIndexAt,
      position,
    });
  };
  player.bus.on('trackChanged', () => saveSession(player.currentTime));
  player.bus.on('state', () => saveSession(player.currentTime));
  player.bus.on('tick', ({ time }) => {
    const now = Date.now();
    if (now - lastSessionSave < 2500) return;
    lastSessionSave = now;
    saveSession(time);
  });

  let sessionRestored = false;
  const savedSession = window.mr.storageGet('session:v2');
  void window.mr.listTracks().then((result) => {
    mark('library-read');
    libraryStore.set(result);
    if (result.ok) enqueueIdle(result.tracks);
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
            player.restoreContext(queue, index, Math.max(0, saved.position ?? 0));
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
            player.restoreContext([track], 0, Math.max(0, savedLegacy.position ?? 0));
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
    if (result.ok) enqueueIdle(result.tracks);
  });
  (window as unknown as Record<string, unknown>).__library = {
    result: () => libraryStore.result,
  };
  window.mr.onLibraryProgress(({ done, total }) => {
    if (rootInfo && total > 0) {
      const roots = libraryStore.result?.roots ?? [];
      const label = roots.length === 1 ? (roots[0] ?? '') : `${roots.length} archives`;
      rootInfo.textContent = `${label} · surveying ${done}/${total}…`;
    }
  });
  libraryStore.onChange((result) => {
    if (rootInfo) {
      const label =
        result.roots.length === 1
          ? (result.roots[0] ?? '')
          : `${result.roots.length} archives`;
      rootInfo.textContent = result.ok
        ? `${label} · ${result.tracks.length} tracks`
        : `${label} · folders unreachable`;
      rootInfo.title = result.ok
        ? ''
        : 'Some music folders could not be read — open settings to review them.';
    }
  });

  const veil = document.getElementById('veil');
  let veilLifted = false;
  const liftVeil = (): void => {
    if (veilLifted) return;
    if (welcomeHoldsVeil()) return;
    veilLifted = true;
    mark('veil-lift');
    if (veil === null) return;
    veil.classList.add('lifted');
    window.setTimeout(() => {
      document.body.classList.remove('welcome-ask');
      veil.remove();
    }, 1150);
  };
  appBus.on('session-restored', liftVeil);
  window.setInterval(liftVeil, 600);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
