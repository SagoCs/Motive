export function fmtTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined && className !== '') node.className = className;
  return node;
}

export function shakeReject(node: HTMLElement): void {
  node.classList.remove('input-reject');
  void node.offsetWidth;
  node.classList.add('input-reject');
}

export function fatal(message: string): void {
  const banner = document.getElementById('fatal-banner');
  if (!banner) return;
  banner.textContent = message;
  banner.hidden = false;
}
