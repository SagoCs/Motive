import type { LyricSize } from '../../shared/types';
import { appBus } from './appBus';

export const fx = {
  pulse: true,
  lantern: true,
  rhythm: true,
  timelineLyrics: true,
  hoverPrompts: true,
  bezelStars: true,
};

export const LYRIC_SCALE: Record<LyricSize, string> = {
  s: '0.85',
  m: '1',
  l: '1.18',
};

export const TIMELINE_SCALE: Record<LyricSize, string> = {
  s: '1.25',
  m: '1.55',
  l: '1.95',
};

export function applyMotionFlags(settings: {
  motionPulse?: boolean;
  motionLantern?: boolean;
  motionRhythm?: boolean;
}): void {
  fx.pulse = settings.motionPulse !== false;
  fx.lantern = settings.motionLantern !== false;
  fx.rhythm = settings.motionRhythm !== false;

  const root = document.documentElement.classList;
  root.toggle('no-pulse', !fx.pulse);
  root.toggle('no-breath', !fx.rhythm);
  appBus.emit('motion-flags', { lantern: fx.lantern });
}

export function applyTimelineLyricsFlag(on: boolean | undefined): void {
  fx.timelineLyrics = on !== false;
  document.documentElement.classList.toggle('no-timeline-lyrics', !fx.timelineLyrics);
}

export function applyHoverPromptsFlag(on: boolean | undefined): void {
  fx.hoverPrompts = on !== false;
  document.documentElement.classList.toggle('no-hover-labels', !fx.hoverPrompts);
}

export function applyBezelStarsFlag(on: boolean | undefined): void {
  fx.bezelStars = on !== false;
  // the stars NEVER lose their clocks (owner ruling 2026-10-08): the toggle
  // fades the whole field, so the sky returns mid-twinkle — no restart, no
  // synchronized bright flash
  document.documentElement.classList.toggle('no-bezel-stars', !fx.bezelStars);
}

export function applyLyricSize(size: LyricSize | undefined): void {
  document.documentElement.style.setProperty('--lyric-scale', LYRIC_SCALE[size ?? 'm']);
}

export function applyTimelineLyricSize(size: LyricSize | undefined): void {
  document.documentElement.style.setProperty('--timeline-lyric-scale', TIMELINE_SCALE[size ?? 'm']);
}
