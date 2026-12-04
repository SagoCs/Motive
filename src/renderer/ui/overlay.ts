import { player } from '../core/player';
import { appBus } from '../core/appBus';
import { startBands, stopBands } from '../core/audioBands';
import { fallbackPalette, applyPalette, applyLyricsInk } from '../core/palette';
import { uiTheme } from '../core/uiTheme';
import { createTransport } from './transport';
import { createLyrics, type LyricsState } from './lyrics';
import type { IndexedTrack, NowPlayingView } from '../../shared/types';
import { ICON_CLOSE, ICON_MAXIMIZE, ICON_MINIMIZE, ICON_NOTE, ICON_SIGIL } from './icons';
import { mountHorizonWave } from './horizonWave';
import { attachHoverLabel } from './hoverLabels';

let stageViewHook: ((view: NowPlayingView | null) => void) | null = null;
let lyricsSyncHook: (() => void) | null = null;

export function stageSetNowPlayingView(view: NowPlayingView | null): void {
  stageViewHook?.(view);
}

export function initOverlay(): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  const artHost = document.querySelector<HTMLDivElement>('#overlay-sigil');
  const titleEl = document.querySelector<HTMLHeadingElement>('#overlay-title');
  const metaEl = document.querySelector<HTMLDivElement>('#overlay-meta');
  const artistEl = document.querySelector<HTMLDivElement>('#overlay-artist');
  const toggleBtn = document.querySelector<HTMLButtonElement>('#overlay-toggle');

  if (!overlay || !artHost || !titleEl) return;
  if (toggleBtn) {
    toggleBtn.innerHTML = ICON_NOTE;
    toggleBtn.addEventListener('click', () => closeNowPlaying());
    // the native title tooltip dies with the label family's birth (owner
    // ruling 2026-10-08). The wording matches the note button's exit state —
    // one action, one name — and the label anchors to the button's left edge
    // so it grows into the screen, never off it
    toggleBtn.removeAttribute('title');
    toggleBtn.setAttribute('aria-label', 'Exit Fullscreen Mode');
    attachHoverLabel(toggleBtn, 'Exit Fullscreen Mode', 'above-left');
  }

  artHost.classList.add('clickable');
  artHost.title = 'Cycle focus: split ⇄ art';
  titleEl.classList.add('clickable');
  titleEl.title = 'Cycle focus';

  const transportHost = document.querySelector<HTMLDivElement>('#overlay-transport');
  if (transportHost) createTransport(transportHost);

  // the window glyphs ride the expanded view: the bezel's own icons, no
  // boxes, and the hand is answered with a glow around the glyph
  // (owner ask 2026-11-30)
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

  const artVeil = document.createElement('div');
  artVeil.id = 'overlay-art-veil';
  artVeil.setAttribute('aria-hidden', 'true');
  document.getElementById('overlay-field')?.insertAdjacentElement('afterend', artVeil);

  for (const side of ['left', 'right'] as const) {
    const zone = document.createElement('div');
    zone.className = `lyrics-zone zone-${side}`;
    zone.addEventListener('click', () => {
      if (!hasLyrics) return;
      savedView = side === 'left' ? 'art' : 'split';
      void window.mr.updateSettings({ nowPlayingView: savedView });
      applySavedView();
    });
    overlay.append(zone);
  }

  const modeDots = document.createElement('div');
  modeDots.id = 'mode-dots';
  for (const view of ['art', 'split', 'lyrics'] as const) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'mode-dot';
    dot.dataset.view = view;
    // the tutorial's hover label replaces the native title tooltip (owner
    // ruling 2026-10-08: bare text, no box, always moonlight)
    const word = view === 'art' ? 'Art' : view === 'split' ? 'Art + Lyrics' : 'Lyrics Only';
    dot.setAttribute('aria-label', word);
    attachHoverLabel(dot, word);
    dot.addEventListener('click', () => {
      if (!hasLyrics) {
        dot.classList.remove('reject-shake');
        void dot.offsetWidth;
        dot.classList.add('reject-shake');
        window.setTimeout(() => dot.classList.remove('reject-shake'), 340);
        return;
      }
      savedView = view;
      void window.mr.updateSettings({ nowPlayingView: savedView });
      applySavedView();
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
        overlay.classList.toggle('with-lyrics', hasLyrics);
        lyricsPane.hidden = !hasLyrics;
        applySavedView();
      },
      undefined,
      { pannable: true },
    );
    lyricsSyncHook = () => overlayLyrics?.syncNow();
  }

  let current: IndexedTrack | null = null;
  let hasLyrics = false;
  let savedView: NowPlayingView = 'art';

  let stageView: NowPlayingView | null = null;
  stageViewHook = (view) => {
    stageView = view;
    applySavedView();
  };

  const applySavedView = (): void => {
    const view = stageView ?? (hasLyrics ? savedView : 'art');
    overlay.classList.toggle('art-focus', view === 'art');
    overlay.classList.toggle('lyrics-mode', view === 'lyrics');
    for (const dot of Array.from(modeDots.children)) {
      const d = dot as HTMLElement;
      d.classList.toggle('active', d.dataset.view === view);
      d.classList.toggle('locked', !hasLyrics && d.dataset.view !== 'art');
    }
    if (!overlay.hidden) wakeModeDots(500);
    window.requestAnimationFrame(syncLyricsPane);
  };

  const attachModeHotkeys = (): void => {
    const order: NowPlayingView[] = ['art', 'split', 'lyrics'];
    document.addEventListener('keydown', (e) => {
      if (overlay.hidden) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (!hasLyrics) return;
        const dir = e.key === 'ArrowRight' ? 1 : -1;
        const at = order.indexOf(savedView);
        const next = order[(at + dir + order.length) % order.length];
        if (next === undefined) return;
        savedView = next;
        void window.mr.updateSettings({ nowPlayingView: savedView });
        applySavedView();
        e.preventDefault();
        return;
      }
      const lyricView = savedView === 'split' || savedView === 'lyrics';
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
    const next: Record<NowPlayingView, NowPlayingView> = { art: 'split', split: 'lyrics', lyrics: 'art' };
    savedView = next[savedView];
    void window.mr.updateSettings({ nowPlayingView: savedView });
    applySavedView();
  };

  artHost.addEventListener('click', cycleFocus);
  titleEl.addEventListener('click', cycleFocus);

  const render = (): void => {
    if (current !== null && current.artFile !== null) {
      const src = current.artFile.startsWith('data:') ? current.artFile : `media://local/${encodeURIComponent(current.artFile)}`;
      const img = document.createElement('img');
      img.className = 'overlay-img';
      img.alt = '';
      img.src = src;
      artHost.replaceChildren(img);
      artHost.classList.add('has-art');
      artVeil.style.backgroundImage = `url("${src}")`;
    } else {
      artHost.innerHTML = ICON_SIGIL;
      artHost.classList.remove('has-art');
      artVeil.style.backgroundImage = '';
    }
    titleEl.replaceChildren();
    if (current !== null) {
      const artist = current.artist ?? '';
      if (artist !== '') {
        const artistSpan = document.createElement('span');
        artistSpan.className = 'ov-line-artist';
        artistSpan.textContent = artist;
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
    if (artistEl !== null) {
      artistEl.textContent = current !== null ? current.artist ?? '' : '';
      artistEl.hidden = current === null || current.artist === null;
    }
    if (metaEl !== null) {
      const parts: string[] = [];
      if (current !== null && current.album !== null) parts.push(current.album);
      if (current !== null && current.year !== null) parts.push(String(current.year));
      if (current !== null && current.bpm !== null) parts.push(`${current.bpm} BPM`);
      metaEl.textContent = parts.join(' · ');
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

  void window.mr.getSettings().then((s) => {
    const loaded = s.nowPlayingView as string | undefined;
    savedView =
      loaded === 'split' || loaded === 'lyrics'
        ? (loaded as NowPlayingView)
        : loaded === 'blur'
          ? 'lyrics'
          : 'art';
    applySavedView();
  });
}

export function isOverlayOpen(): boolean {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  return overlay !== null && !overlay.hidden;
}

export function openNowPlaying(): void {
  setOverlay(true);
}

export function openNowPlayingFromRect(from: DOMRect | null, imageUrl: string | null): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  if (overlay === null) return;
  const animate = from !== null && from.width > 4 && from.height > 4;
  setOverlay(true);
  if (!animate || from === null) return;

  const target = document.getElementById('overlay-sigil');
  if (target === null) return;
  target.style.opacity = '0';

  const isArtMode = overlay.classList.contains('art-focus');
  if (!isArtMode) overlay.classList.add('morphing');

  const ghost = document.createElement('div');
  ghost.className = 'morph-ghost';
  if (imageUrl !== null) {
    const img = document.createElement('img');
    img.alt = '';
    img.src = imageUrl;
    ghost.append(img);
  }

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      const dest = target.getBoundingClientRect();
      if (dest.width < 4 || dest.height < 4) {
        ghost.remove();
        target.style.opacity = '';
        return;
      }
      ghost.style.left = `${dest.left}px`;
      ghost.style.top = `${dest.top}px`;
      ghost.style.width = `${dest.width}px`;
      ghost.style.height = `${dest.height}px`;
      ghost.style.borderRadius = getComputedStyle(target).borderRadius;
      document.body.append(ghost);

      const dx = from.left - dest.left;
      const dy = from.top - dest.top;
      const sx = from.width / dest.width;
      const sy = from.height / dest.height;
      ghost.style.transform = `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`;

      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          ghost.classList.add('run');
          ghost.style.transform = 'translate(0, 0) scale(1, 1)';
        });
      });

      window.setTimeout(() => {
        ghost.remove();
        target.style.opacity = '';
        overlay.classList.remove('morphing');
      }, 640);
    });
  });
}

export function closeNowPlaying(): void {
  setOverlay(false);
}

export function toggleNowPlaying(): void {
  if (isOverlayOpen()) closeNowPlaying();
  else openNowPlaying();
}

function setOverlay(open: boolean): void {
  const overlay = document.querySelector<HTMLDivElement>('#overlay');
  if (!overlay) return;
  overlay.hidden = !open;
  uiTheme.setFullscreenLock(open);
  requestAnimationFrame(() => overlay.classList.toggle('open', open));
  if (open) {
    startBands();
    appBus.emit('expanse-visibility', { open: true });
    requestAnimationFrame(() => lyricsSyncHook?.());
  } else {
    appBus.emit('expanse-visibility', { open: false });
    stopBands();
  }
}
