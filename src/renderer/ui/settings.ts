import { ICON_SETTINGS } from './icons';
import { applyHoverPromptsFlag, applyMotionFlags } from '../core/fx';
import { settingsWorld, type SettingDef } from './settingsRoomSurface';
import type { Settings } from '../../shared/types';

export function initSettingsPanel(): void {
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
  const onOff = (key: 'motionWave' | 'hoverPrompts') => ({
    value: (): string => flag(latest?.[key]),
    activate: (): void => save({ [key]: latest?.[key] === false }),
  });

  const motionDefs: SettingDef[] = [
    {
      id: 'set-motion-wave',
      label: 'Music visualizer',
      description: 'Toggle the visualizer in fullscreen mode',
      type: 'toggle',
      ...onOff('motionWave'),
    },
    {
      id: 'set-hover-prompts',
      label: 'Hover prompts',
      description: 'Hide or show hints beside certain buttons and controls',
      type: 'toggle',
      ...onOff('hoverPrompts'),
    },
  ];

  function refreshFrom(settings: Settings): void {
    latest = settings;
    applyMotionFlags(settings);
    applyHoverPromptsFlag(settings.hoverPrompts);
    settingsWorld.refresh();
  }

  gearBtn.addEventListener('click', () => {
    const wasOpen = settingsWorld.isOpen();
    settingsWorld.toggle();
    if (!wasOpen) void window.mr.getSettings().then(refreshFrom);
  });

  settingsWorld.init({ motion: motionDefs }, { onClosed: () => {} });
}
