import { ICON_SETTINGS } from './icons';
import { applyBezelStarsFlag, applyHoverPromptsFlag, applyMotionFlags, applyLyricSize, applyTimelineLyricsFlag, applyTimelineLyricSize, LYRIC_SCALE, TIMELINE_SCALE } from '../core/fx';
import { settingsWorld, type SettingDef } from './settingsWorld';
import type { LyricSize, Settings } from '../../shared/types';

export function applyLyricsLayout(align?: 'left' | 'middle' | 'right', pane?: 'left' | 'right'): void {
  const overlay = document.getElementById('overlay');
  if (overlay === null) return;
  overlay.classList.toggle('align-left', align === 'left');
  overlay.classList.toggle('align-middle', align === 'middle');
  overlay.classList.toggle('align-right', align === 'right');
  overlay.classList.toggle('pane-left', pane === 'left');
}

const SIZE_OPTIONS = [
  { value: 's', label: 'Small' },
  { value: 'm', label: 'Medium' },
  { value: 'l', label: 'Large' },
];

export function initSettingsPanel(onLibraryChanged: () => void): void {
  const must = <T extends Element>(sel: string): T => {
    const node = document.querySelector<T>(sel);
    if (node === null) throw new Error('missing ' + sel);
    return node;
  };

  const gearBtn = must<HTMLButtonElement>('#btn-settings');

  gearBtn.innerHTML = ICON_SETTINGS;
  gearBtn.classList.add('no-drag');

  let latest: Settings | null = null;

  const save = (patch: Partial<Settings>): void => {
    void window.mr.updateSettings(patch).then(refreshFrom);
  };

  const flag = (value: boolean | undefined): string => (value !== false ? 'on' : 'off');
  const onOff = (
    key: 'motionPulse' | 'motionLantern' | 'motionRhythm' | 'timelineLyrics' | 'hoverPrompts' | 'bezelStars',
  ) => ({
    value: (): string => flag(latest?.[key]),
    activate: (): void => save({ [key]: latest?.[key] === false }),
  });

  const motionDefs: SettingDef[] = [
    {
      id: 'set-motion-pulse',
      label: 'Ambient pulse',
      description: 'Expanded songs have audio-reactive backgrounds',
      type: 'toggle',
      ...onOff('motionPulse'),
    },
    {
      id: 'set-motion-cursor',
      label: 'Cursor trail',
      description: 'Remove the particle effects of the cursor',
      type: 'toggle',
      ...onOff('motionLantern'),
    },
    {
      id: 'set-motion-rhythm',
      label: 'Breathing art',
      description: 'Expanded songs have audio-reactive cover arts',
      type: 'toggle',
      ...onOff('motionRhythm'),
    },
    {
      id: 'set-hover-prompts',
      label: 'Hover prompts',
      description: 'The bare words beside controls when you rest on them',
      type: 'toggle',
      ...onOff('hoverPrompts'),
    },
    {
      id: 'set-bezel-stars',
      label: 'Bezel stars',
      description: 'The drifting stars in the top bezel',
      type: 'toggle',
      ...onOff('bezelStars'),
    },
  ];

  const lyricsDefs: SettingDef[] = [
    {
      id: 'set-timeline-size',
      label: 'Timeline lyric size',
      type: 'choice',
      options: SIZE_OPTIONS,
      value: (): string => latest?.timelineLyricSize ?? 'm',
      choose: (value): void => save({ timelineLyricSize: value as LyricSize }),
      sample: {
        text: 'Lyrics look like this',
        sizeFor: (value): string => `calc(16px * ${TIMELINE_SCALE[value as LyricSize]})`,
        sizeCurrent: (): string => 'calc(16px * var(--timeline-lyric-scale, 1))',
      },
    },
    {
      id: 'set-fullsize',
      label: 'Fullscreen lyrics size',
      type: 'choice',
      options: SIZE_OPTIONS,
      value: (): string => latest?.lyricSize ?? 'm',
      choose: (value): void => save({ lyricSize: value as LyricSize }),
      sample: {
        text: 'Lyrics look like this',
        sizeFor: (value): string => `calc(34px * ${LYRIC_SCALE[value as LyricSize]})`,
        sizeCurrent: (): string => 'calc(34px * var(--lyric-scale, 1))',
      },
    },
    {
      id: 'set-align',
      label: 'Lyric alignment',
      description: 'How lyrics are aligned in the expanded view',
      type: 'choice',
      options: [
        { value: 'left', label: 'Left' },
        { value: 'middle', label: 'Middle' },
        { value: 'right', label: 'Right' },
      ],
      value: (): string => latest?.lyricAlign ?? 'left',
      choose: (value): void => save({ lyricAlign: value as 'left' | 'middle' | 'right' }),
    },
    {
      id: 'set-pane',
      label: 'Lyrics pane side',
      description: 'Which side of the art the lyrics live on',
      type: 'choice',
      options: [
        { value: 'left', label: 'Left' },
        { value: 'right', label: 'Right' },
      ],
      value: (): string => latest?.lyricPane ?? 'right',
      choose: (value): void => save({ lyricPane: value as 'left' | 'right' }),
    },
    {
      id: 'set-timeline-lyrics',
      label: 'Lyrics above the timeline',
      description: 'Toggle visibility of the current lyric line.',
      type: 'toggle',
      ...onOff('timelineLyrics'),
    },
  ];

  function refreshFrom(settings: Settings): void {
    latest = settings;
    applyMotionFlags(settings);
    applyLyricSize(settings.lyricSize);
    applyTimelineLyricSize(settings.timelineLyricSize);
    applyTimelineLyricsFlag(settings.timelineLyrics);
    applyHoverPromptsFlag(settings.hoverPrompts);
    applyBezelStarsFlag(settings.bezelStars);
    applyLyricsLayout(settings.lyricAlign, settings.lyricPane);
    settingsWorld.refresh();
  }

  gearBtn.addEventListener('click', () => {
    const wasOpen = settingsWorld.isOpen();
    settingsWorld.toggle();
    if (!wasOpen) void window.mr.getSettings().then(refreshFrom);
  });

  settingsWorld.init(
    { motion: motionDefs, lyrics: lyricsDefs },
    { onClosed: () => {} },
  );
}
