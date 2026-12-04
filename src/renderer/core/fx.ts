import type { LyricSize } from '../../shared/types';
import { appBus } from './appBus';

export const fx = {
  pulse: false,
  wave: true,
  lantern: true,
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
  motionWave?: boolean;
  motionLantern?: boolean;
}): void {
  fx.pulse = false;
  fx.wave = settings.motionWave !== false;
  fx.lantern = settings.motionLantern !== false;

  const root = document.documentElement.classList;
  root.add('no-pulse');
  appBus.emit('motion-flags', { lantern: fx.lantern, wave: fx.wave });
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
