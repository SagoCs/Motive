import { el } from '../core/dom';
import { fmtTime } from '../core/dom';
import { player } from '../core/player';
import { appBus } from '../core/appBus';
import { primaryOf } from '../core/searchIndex';
import { queueRiverSurface } from './queueRiverSurface';
import { shelfSurface } from './shelfSurface';
import { ICON_PAUSE, ICON_PLAY, ICON_PREV, ICON_NEXT, ICON_VOLUME, ICON_VOLUME_MUTE, ICON_LOOP } from './icons';
import { attachHoverLabel } from './hoverLabels';
import type { LoopMode } from '../../shared/types';

const ICON_QUEUE = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" width="17" height="17" aria-hidden="true"><path d="M9.5 6.5h10M9.5 12h10M9.5 17.5h10"/><circle cx="5.4" cy="6.5" r="1.15" fill="currentColor" stroke="none"/><circle cx="5.4" cy="12" r="1.15" fill="currentColor" stroke="none"/><circle cx="5.4" cy="17.5" r="1.15" fill="currentColor" stroke="none"/></svg>`;

export interface TransportHandle {
  setInteractivity(enabled: boolean): void;
}

export function createTransport(host: HTMLElement): TransportHandle {
  const timeNow = el('span', 'mono transport-time');
  timeNow.textContent = '0:00';

  const prevBtn = el('button', 'icon-btn transport-skip');
  prevBtn.type = 'button';
  prevBtn.setAttribute('aria-label', 'Previous track');
  prevBtn.innerHTML = ICON_PREV;
  prevBtn.disabled = true;

  const btn = el('button', 'icon-btn transport-toggle');
  btn.type = 'button';
  btn.setAttribute('aria-label', 'Play or pause');
  btn.innerHTML = ICON_PLAY;

  const nextBtn = el('button', 'icon-btn transport-skip');
  nextBtn.type = 'button';
  nextBtn.setAttribute('aria-label', 'Next track');
  nextBtn.innerHTML = ICON_NEXT;
  nextBtn.disabled = true;

  const scrub = el('div', 'scrub');
  scrub.setAttribute('role', 'slider');
  scrub.setAttribute('aria-label', 'Seek');
  scrub.setAttribute('aria-valuemin', '0');
  scrub.setAttribute('aria-valuemax', '0');

  const fill = el('div', 'scrub-fill');
  const knob = el('div', 'scrub-knob');
  const lyric = el('div', 'transport-lyric');
  const lyricText = el('span', 'transport-lyric-text');
  lyric.append(lyricText);
  lyric.hidden = true;
  scrub.append(fill, knob);

  const timeTotal = el('span', 'mono transport-time transport-time-total');
  timeTotal.textContent = '0:00';

  const volBtn = el('button', 'icon-btn btn-small vol-toggle');
  volBtn.type = 'button';
  volBtn.setAttribute('aria-label', 'Mute or restore volume');
  const volIcon = el('span', 'vol-icon');
  volIcon.innerHTML = ICON_VOLUME;
  volBtn.append(volIcon);
  const volReadout = el('span', 'vol-readout');
  volBtn.append(volReadout);
  const volRail = el('div', 'vol-rail');
  const volFill = el('div', 'vol-fill');
  const volKnob = el('div', 'vol-knob');
  volRail.append(volFill, volKnob);
  let lastNonZero = player.volume > 0 ? player.volume : 1;
  let lastVolMuted: boolean | null = null;
  const applyVolumeUi = (v: number): void => {
    const pct = Math.round(v * 100);
    volFill.style.width = `${pct}%`;
    volKnob.style.left = `${pct}%`;
    const muted = v <= 0;
    if (muted !== lastVolMuted) {
      lastVolMuted = muted;
      volIcon.innerHTML = muted ? ICON_VOLUME_MUTE : ICON_VOLUME;
    }
    volReadout.textContent = String(pct);
  };
  let volDragging = false;
  let volPeekTimer = 0;
  let lastVol = player.volume;
  const flashVolPeek = (): void => {
    volBtn.classList.add('volume-peek');
    volRail.classList.add('dragging');
    if (volPeekTimer !== 0) window.clearTimeout(volPeekTimer);
    volPeekTimer = window.setTimeout(() => {
      volPeekTimer = 0;
      if (!volDragging) {
        volBtn.classList.remove('volume-peek');
        volRail.classList.remove('dragging');
      }
    }, 850);
  };
  applyVolumeUi(player.volume);
  player.bus.on('volume', ({ volume }) => {
    applyVolumeUi(volume);
    if (!volDragging && Math.abs(volume - lastVol) > 0.0001) flashVolPeek();
    lastVol = volume;
  });
  const persistVolume = (): void => {
    void window.mr.updateSettings({ volume: player.volume });
  };
  volBtn.addEventListener('click', () => {
    const next = player.volume > 0 ? 0 : lastNonZero;
    if (next > 0) lastNonZero = next;
    player.setVolume(next);
    persistVolume();
  });
  const setFromPointer = (e: PointerEvent): void => {
    const rect = volRail.getBoundingClientRect();
    const frac = rect.width > 0 ? Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) : 0;
    if (frac > 0) lastNonZero = frac;
    player.setVolume(frac);
  };
  volRail.addEventListener('pointerdown', (e) => {
    volDragging = true;
    if (volPeekTimer !== 0) {
      window.clearTimeout(volPeekTimer);
      volPeekTimer = 0;
    }
    volRail.classList.add('dragging');
    volRail.setPointerCapture(e.pointerId);
    volBtn.classList.add('volume-peek');
    setFromPointer(e);
  });
  volRail.addEventListener('pointermove', (e) => {
    if (volDragging) setFromPointer(e);
  });
  volRail.addEventListener('pointerup', () => {
    volDragging = false;
    volRail.classList.remove('dragging');
    volBtn.classList.remove('volume-peek');
    persistVolume();
  });
  volRail.addEventListener('pointercancel', () => {
    volDragging = false;
    volRail.classList.remove('dragging');
    volBtn.classList.remove('volume-peek');
  });

  const queueBtn = el('button', 'icon-btn btn-small');
  queueBtn.id = 'queue-toggle';
  queueBtn.classList.add('queue-toggle');
  queueBtn.type = 'button';
  queueBtn.setAttribute('aria-label', 'Up next queue');
  queueBtn.setAttribute('aria-pressed', 'false');
  queueBtn.innerHTML = ICON_QUEUE;
  attachHoverLabel(queueBtn, 'Queue', 'above');

  const loopBtn = el('button', 'icon-btn btn-small loop-toggle');
  loopBtn.type = 'button';
  loopBtn.innerHTML = ICON_LOOP;
  const renderLoop = (): void => {
    const mode = player.loop;
    loopBtn.classList.toggle('lit', mode !== 'off');
    loopBtn.setAttribute('aria-label', mode === 'off' ? 'Loop: off' : 'Loop: repeat this song');
    loopBtn.setAttribute('aria-pressed', mode !== 'off' ? 'true' : 'false');
  };
  renderLoop();
  player.bus.on('loopMode', renderLoop);
  loopBtn.addEventListener('click', () => {
    const next: LoopMode = player.loop === 'off' ? 'forever' : 'off';
    player.setLoopMode(next);
    void window.mr.updateSettings({ loopMode: next });
  });

  host.append(prevBtn, btn, nextBtn, timeNow, scrub, timeTotal, loopBtn, volBtn, volRail);
  host.append(lyric);

  const bottomBar = host.parentElement;
  if (bottomBar !== null) bottomBar.insertBefore(queueBtn, host);

  const syncQueueButton = (open: boolean): void => {
    queueBtn.classList.toggle('lit', open);
    queueBtn.setAttribute('aria-pressed', open ? 'true' : 'false');
  };
  queueBtn.addEventListener('click', () => {
    if (document.body.classList.contains('overlay-open')) return;
    queueRiverSurface.toggle();
  });
  appBus.on('queue-river-opened', () => syncQueueButton(true));
  appBus.on('queue-river-closed', () => syncQueueButton(false));
  appBus.on('expanse-visibility', ({ open }) => {
    if (open) queueBtn.setAttribute('aria-disabled', 'true');
    else queueBtn.removeAttribute('aria-disabled');
  });

  let dragging = false;
  let scrubHovered = false;
  let paintedLabel = '';
  let paintedTotal = '';
  let paintedFrac = -1;
  let paintedMax = '';
  let paintedNow = '';
  let anchorTime = 0;
  let anchorNow = 0;
  let lastRawTime = -1;

  const syncKnobPosition = (frac: number): void => {
    knob.style.left = `${(clamp01(frac) * 100).toFixed(4)}%`;
  };

  const setBarFraction = (frac: number): void => {
    const f = clamp01(frac);
    fill.style.transform = `translateY(-50%) scaleX(${f.toFixed(5)})`;
    if (scrubHovered || dragging) syncKnobPosition(f);
  };

  scrub.addEventListener('pointerenter', () => {
    scrubHovered = true;
    syncKnobPosition(paintedFrac < 0 ? 0 : paintedFrac);
  });
  scrub.addEventListener('pointerleave', () => {
    scrubHovered = false;
  });

  const paintFromClock = (time: number, duration: number): void => {
    if (!dragging) {
      const label = fmtTime(time);
      if (label !== paintedLabel) {
        paintedLabel = label;
        timeNow.textContent = label;
      }
      const now = performance.now();
      if (!player.playing || anchorNow === 0 || lastRawTime < 0 || Math.abs(time - lastRawTime) > 0.35) {
        anchorTime = time;
        anchorNow = now;
      } else if (time !== lastRawTime) {
        const pred = anchorTime + (now - anchorNow) / 1000;
        if (Math.abs(pred - time) > 0.25) {
          anchorTime = time;
          anchorNow = now;
        }
      }
      lastRawTime = time;
      const displayTime =
        player.playing && duration > 0
          ? Math.min(duration, Math.max(0, anchorTime + (now - anchorNow) / 1000))
          : time;
      const frac = duration > 0 ? clamp01(displayTime / duration) : 0;
      if (Math.abs(frac - paintedFrac) > 0.00001 || (frac === 0 && paintedFrac !== 0) || (frac === 1 && paintedFrac !== 1)) {
        paintedFrac = frac;
        setBarFraction(frac);
      }
    }
    const total = fmtTime(duration);
    if (total !== paintedTotal) {
      paintedTotal = total;
      timeTotal.textContent = total;
    }
    const maxLabel = String(Math.floor(duration));
    if (maxLabel !== paintedMax) {
      paintedMax = maxLabel;
      scrub.setAttribute('aria-valuemax', maxLabel);
    }
    if (!dragging) {
      const nowLabel = String(Math.floor(time));
      if (nowLabel !== paintedNow) {
        paintedNow = nowLabel;
        scrub.setAttribute('aria-valuenow', nowLabel);
      }
    }
  };

  let lastPlayingIcon: boolean | null = null;
  const renderState = (): void => {
    const playing = player.playing;
    if (playing !== lastPlayingIcon) {
      lastPlayingIcon = playing;
      btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    }
    btn.classList.toggle('is-playing', playing);
    prevBtn.disabled = !player.hasPrev() && !playing;
    nextBtn.disabled = !player.hasNext();
  };

  const renderQueue = (): void => {
    prevBtn.disabled = !player.hasPrev();
    nextBtn.disabled = !player.hasNext();
  };

  const timeFromPointer = (clientX: number): number => {
    const rect = scrub.getBoundingClientRect();
    const frac = rect.width > 0 ? clamp01((clientX - rect.left) / rect.width) : 0;
    return frac * player.duration;
  };

  btn.addEventListener('click', () => player.toggle());
  prevBtn.addEventListener('click', () => player.prev());
  nextBtn.addEventListener('click', () => player.next());

  scrub.addEventListener('pointerdown', (e) => {
    if (player.duration <= 0) return;
    dragging = true;
    scrub.classList.add('dragging');
    scrub.setPointerCapture(e.pointerId);
    const t = timeFromPointer(e.clientX);
    const frac = clamp01(t / player.duration);
    paintedFrac = frac;
    setBarFraction(frac);
    timeNow.textContent = fmtTime(t);
  });
  scrub.addEventListener('pointermove', (e) => {
    if (!dragging || player.duration <= 0) return;
    const t = timeFromPointer(e.clientX);
    const frac = clamp01(t / player.duration);
    paintedFrac = frac;
    setBarFraction(frac);
    timeNow.textContent = fmtTime(t);
  });
  scrub.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    scrub.classList.remove('dragging');
    lastRawTime = -1;
    anchorNow = 0;
    player.seek(timeFromPointer(e.clientX));
  });
  scrub.addEventListener('pointercancel', () => {
    if (!dragging) return;
    dragging = false;
    scrub.classList.remove('dragging');
  });

  let lastNpKey: string | null = null;
  const renderNowPlaying = (): void => {
    const track = player.currentTrack;
    if (track === null) {
      if (lastNpKey === '') return;
      lastNpKey = '';
      lyricText.replaceChildren();
      lyric.hidden = true;
      return;
    }
    const artist = primaryOf(track);
    const key = `${track.id}\u0001${player.playing ? 1 : 0}\u0001${track.title}\u0001${artist ?? ''}`;
    if (key === lastNpKey) return;
    lastNpKey = key;
    lyricText.replaceChildren();
    const hasArtist = artist !== null && artist.trim() !== '';
    const lead = document.createElement('span');
    lead.className = 'tl-dim tl-lead';
    lead.textContent = player.playing ? 'Playing' : 'Paused';
    const gap = document.createTextNode(' ');
    const song = document.createElement('span');
    song.className = hasArtist ? 'tl-bright tl-link' : 'tl-bright';
    song.textContent = track.title;
    if (hasArtist) {
      song.addEventListener('click', (e) => {
        e.stopPropagation();
        shelfSurface.goToPlayingSong();
      });
    }
    lyricText.append(lead, gap, song);
    if (hasArtist) {
      const by = document.createElement('span');
      by.className = 'tl-dim';
      by.textContent = ' by ';
      const art = document.createElement('span');
      art.className = 'tl-bright tl-link';
      art.textContent = artist;
      art.addEventListener('click', (e) => {
        e.stopPropagation();
        shelfSurface.goToPlayingArtist();
      });
      lyricText.append(by, art);
    }
    lyric.hidden = false;
    lyric.classList.remove('upcoming', 'paused');
  };

  player.bus.on('tick', ({ time, duration }) => paintFromClock(time, duration));
  player.bus.on('state', () => {
    renderState();
    renderNowPlaying();
  });
  player.bus.on('ended', () => {
    renderState();
    renderNowPlaying();
  });
  player.bus.on('queue', () => {
    renderQueue();
    renderNowPlaying();
  });
  player.bus.on('trackChanged', () => {
    renderQueue();
    renderNowPlaying();
  });
  player.bus.on('queueMutated', () => {
    renderQueue();
    renderNowPlaying();
  });
  appBus.on('track-selected', () => renderNowPlaying());
  renderNowPlaying();

  return {
    setInteractivity: (enabled) => host.classList.toggle('is-disabled', !enabled),
  };
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
