import { player } from '../core/player';
import { appBus } from '../core/appBus';
import { libraryStore } from '../core/libraryStore';
import { isOverlayClosing, isOverlayOpen, toggleNowPlaying } from './overlay';
import { ICON_NOTE } from './icons';
import { attachHoverLabel } from './hoverLabels';
import { uiTheme } from '../core/uiTheme';
import { shelfSurface } from './shelfSurface';
import { artistRiverSurface } from './artistRiverSurface';
import { songsRoomSurface } from './songsRoomSurface';
import { searchRoomSurface } from './searchRoomSurface';
import { settingsWorld } from './settingsRoomSurface';
import { playlistRiverSurface } from './playlistRiverSurface';
import { mostPlayedRiverSurface } from './mostPlayedRiverSurface';
import { queueRiverSurface } from './queueRiverSurface';
import { bufferBack, clearBufferedBack } from './worldBack';

const isSearchAllowed = (): boolean =>
  !settingsWorld.isOpen() &&
  !searchRoomSurface.isOpen() &&
  !isOverlayClosing() &&
  !queueRiverSurface.isClosing();

export function initBrowser(): void {
  const summonZone = document.querySelector<HTMLElement>('#summon-zone');
  const summonPill = document.querySelector<HTMLElement>('#summon-pill');
  const summonField = document.querySelector<HTMLElement>('#summon-field');
  const summonWord = document.querySelector<HTMLElement>('#summon-word');
  const summonHint = document.querySelector<HTMLElement>('#summon-hint');
  if (summonZone !== null && summonPill !== null && summonField !== null && summonWord !== null) {
    let morphed = false;
    const evenPx = (n: number): number => Math.ceil(n / 2) * 2;
    const syncSummonMetrics = (): void => {
      const max = Math.max(60, summonZone.clientWidth - 220);
      const wordW = evenPx(summonWord.offsetWidth);
      const hintW = summonHint !== null ? evenPx(Math.min(summonHint.offsetWidth, max)) : wordW;
      const shift = Math.max(0, (hintW - wordW) / 2);
      summonField.style.width = `${hintW}px`;
      summonZone.style.setProperty('--summon-shift', `${shift}px`);
      summonZone.style.setProperty('--summon-clip', `${shift}px`);
    };
    const setHovered = (on: boolean): void => {
      summonZone.classList.toggle('lit', on);
      if (morphed !== on) {
        morphed = on;
        summonZone.classList.toggle('morph', morphed);
      }
    };
    syncSummonMetrics();
    document.fonts?.ready.then(() => syncSummonMetrics());
    window.addEventListener('resize', syncSummonMetrics);
    summonPill.addEventListener('pointerenter', () => setHovered(true));
    summonPill.addEventListener('pointerleave', () => setHovered(false));
    summonPill.addEventListener('click', () => {
      if (!isSearchAllowed()) return;
      setHovered(false);
      searchRoomSurface.open();
    });
  }

  const npBtn = document.querySelector<HTMLButtonElement>('#np-open');
  if (npBtn) {
    npBtn.innerHTML = ICON_NOTE;
    npBtn.setAttribute('aria-label', 'Enter Fullscreen Mode');
    npBtn.addEventListener('click', () => toggleNowPlaying());
    attachHoverLabel(npBtn, () => (isOverlayOpen() ? 'Exit Fullscreen Mode' : 'Enter Fullscreen Mode'), 'above');
    appBus.on('track-selected', () => {
      npBtn.disabled = false;
      npBtn.classList.add('lit');
    });
  }

  appBus.on('track-selected', ({ track }) => {
    uiTheme.setBase(track.palette, track.paletteWeights);
  });
  let playbackFailures = 0;
  player.bus.on('state', ({ playing }) => {
    if (playing) playbackFailures = 0;
  });
  player.bus.on('error', () => {
    const cur = player.currentTrack;
    if (cur !== null && libraryStore.getTrackList().some((t) => t.id === cur.id)) {
      playbackFailures = 0;
      return;
    }
    playbackFailures += 1;
    if (playbackFailures <= 5) {
      player.next();
    } else {
      playbackFailures = 0;
      player.pause();
    }
  });
  player.bus.on('queueMutated', () => {
    if (player.currentTrack !== null) return;
    uiTheme.setBase(null);
    const btn = document.querySelector<HTMLButtonElement>('#np-open');
    if (btn !== null) {
      btn.disabled = true;
      btn.classList.remove('lit');
    }
  });
  appBus.on('expanse-visibility', ({ open }) => {
    document.querySelector('#np-open')?.setAttribute('aria-label', open ? 'Exit Fullscreen Mode' : 'Enter Fullscreen Mode');
    for (const surface of [artistRiverSurface, songsRoomSurface, playlistRiverSurface, mostPlayedRiverSurface, queueRiverSurface]) {
      if (!surface.isOpen()) continue;
      if (open) surface.park();
      else surface.unpark();
    }
  });

  wireGlobalKeys();

  libraryStore.onChange(() => {
    if (libraryStore.getTrackList().length === 0) {
      uiTheme.setBase(null);
      uiTheme.clearShelfSelection();
      uiTheme.popSelection();
    }
    render();
  });
  render();
}

const VOLUME_STEP = 0.05;
let volumeSaveTimer = 0;

const adjustVolume = (delta: number): void => {
  const next = Math.round(Math.min(1, Math.max(0, player.volume + delta)) * 100) / 100;
  player.setVolume(next);
  if (volumeSaveTimer !== 0) window.clearTimeout(volumeSaveTimer);
  volumeSaveTimer = window.setTimeout(() => {
    volumeSaveTimer = 0;
    void window.mr.updateSettings({ volume: player.volume });
  }, 180);
};

function wireGlobalKeys(): void {
  window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    const inInput = target instanceof Element && target.closest('input, textarea, select') !== null;
    const settingsOpen = settingsWorld.isOpen();

    if (e.key === 'Escape') {
      if (settingsOpen) {
        settingsWorld.back();
        e.preventDefault();
        return;
      }
      if (searchRoomSurface.isOpen()) {
        if (searchRoomSurface.isClosing()) bufferBack();
        else searchRoomSurface.close();
        e.preventDefault();
        return;
      }
      if (isOverlayOpen()) {
        toggleNowPlaying();
        e.preventDefault();
        return;
      }
      if (isOverlayClosing()) {
        bufferBack();
        e.preventDefault();
        return;
      }
      if (queueRiverSurface.isOpen()) {
        if (queueRiverSurface.isClosing()) bufferBack();
        else queueRiverSurface.close();
        e.preventDefault();
        return;
      }
      if (playlistRiverSurface.close()) {
        e.preventDefault();
        return;
      }
      if (mostPlayedRiverSurface.close()) {
        e.preventDefault();
        return;
      }
      if (artistRiverSurface.back()) {
        e.preventDefault();
        return;
      }
      if (songsRoomSurface.back()) {
        e.preventDefault();
        return;
      }
      if (shelfSurface.clearOnEscape()) {
        e.preventDefault();
        return;
      }
      return;
    }

    clearBufferedBack();

    if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        adjustVolume(VOLUME_STEP);
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        adjustVolume(-VOLUME_STEP);
        return;
      }
      if (!inInput && e.key === 'ArrowLeft') {
        e.preventDefault();
        player.prev();
        return;
      }
      if (!inInput && e.key === 'ArrowRight') {
        e.preventDefault();
        player.next();
        return;
      }
    }

    if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      if (!inInput && e.key === 'ArrowLeft') {
        e.preventDefault();
        if (player.currentTrack !== null) player.seek(player.currentTime - 5);
        return;
      }
      if (!inInput && e.key === 'ArrowRight') {
        e.preventDefault();
        if (player.currentTrack !== null) player.seek(player.currentTime + 5);
        return;
      }
    }

    if (e.ctrlKey || e.altKey || e.metaKey) return;

    if (!inInput && settingsOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        settingsWorld.arrowStep(e.key === 'ArrowDown' ? 1 : -1, e.repeat);
        e.preventDefault();
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        settingsWorld.stepView(e.key === 'ArrowRight' ? 1 : -1);
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter') {
        settingsWorld.activateCenter();
        e.preventDefault();
        return;
      }
    }

    if (!inInput && !settingsOpen && !searchRoomSurface.isOpen() && !isOverlayOpen() && queueRiverSurface.isOpen()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        queueRiverSurface.arrowStep(e.key === 'ArrowDown' ? 1 : -1, e.repeat);
        e.preventDefault();
        return;
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        return;
      }
      if (e.key === 'Enter') {
        queueRiverSurface.activateCenter();
        e.preventDefault();
        return;
      }
    }

    if (!inInput && !settingsOpen && !searchRoomSurface.isOpen() && !isOverlayOpen()) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const dir: 1 | -1 = e.key === 'ArrowDown' ? 1 : -1;
        if (playlistRiverSurface.isOpen()) {
          playlistRiverSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
        if (mostPlayedRiverSurface.isOpen()) {
          mostPlayedRiverSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
        if (artistRiverSurface.isOpen()) {
          artistRiverSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
        if (songsRoomSurface.isOpen()) {
          songsRoomSurface.arrowStep(dir, e.repeat);
          e.preventDefault();
          return;
        }
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (playlistRiverSurface.isOpen() || mostPlayedRiverSurface.isOpen()) {
          e.preventDefault();
          return;
        }
        if (artistRiverSurface.isOpen()) {
          artistRiverSurface.albumStep(e.key === 'ArrowRight' ? 1 : -1, e.repeat);
          e.preventDefault();
          return;
        }
        if (songsRoomSurface.isOpen()) {
          songsRoomSurface.stepSort(e.key === 'ArrowRight' ? 1 : -1);
          e.preventDefault();
          return;
        }
        if (!artistRiverSurface.isOpen()) {
          shelfSurface.step(e.key === 'ArrowRight' ? 1 : -1, e.repeat);
          e.preventDefault();
          return;
        }
      }
      if (e.key === 'Enter') {
        if (playlistRiverSurface.isOpen()) {
          playlistRiverSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (mostPlayedRiverSurface.isOpen()) {
          mostPlayedRiverSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (artistRiverSurface.isOpen()) {
          artistRiverSurface.activateCenter();
          e.preventDefault();
          return;
        }
        if (songsRoomSurface.isOpen()) {
          songsRoomSurface.activateCenter();
          e.preventDefault();
          return;
        }
        shelfSurface.activateCenter();
        e.preventDefault();
        return;
      }
    }

    if (!inInput && e.code === 'Space') {
      e.preventDefault();
      player.toggle();
      return;
    }

    if (inInput) return;
    if (!isSearchAllowed()) return;

    if (e.key === '/') {
      e.preventDefault();
      searchRoomSurface.open();
      return;
    }

    if (e.key.length === 1) {
      e.preventDefault();
      searchRoomSurface.open(e.key);
    }
  });

  window.addEventListener('keyup', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (settingsWorld.isOpen()) {
      settingsWorld.arrowRelease();
      return;
    }
    if (queueRiverSurface.isOpen()) {
      queueRiverSurface.arrowRelease();
      return;
    }
    if (playlistRiverSurface.isOpen()) {
      playlistRiverSurface.arrowRelease();
      return;
    }
    if (mostPlayedRiverSurface.isOpen()) {
      mostPlayedRiverSurface.arrowRelease();
      return;
    }
    if (artistRiverSurface.isOpen()) {
      artistRiverSurface.arrowRelease();
      return;
    }
    if (songsRoomSurface.isOpen()) {
      songsRoomSurface.arrowRelease();
      return;
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      shelfSurface.stepRelease(e.key === 'ArrowRight' ? 1 : -1);
    }
  });

  window.addEventListener('blur', () => {
    shelfSurface.stepRelease();
  });
}

function render(): void {
  shelfSurface.setBrowserVisible(true);
}
