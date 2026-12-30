import { appBus } from './appBus';

export const fx = {
  wave: true,
  hoverPrompts: true,
};

export function applyMotionFlags(settings: { motionWave?: boolean }): void {
  fx.wave = settings.motionWave !== false;
  appBus.emit('motion-flags', { wave: fx.wave });
}

export function applyHoverPromptsFlag(on: boolean | undefined): void {
  fx.hoverPrompts = on !== false;
  document.documentElement.classList.toggle('no-hover-labels', !fx.hoverPrompts);
}
