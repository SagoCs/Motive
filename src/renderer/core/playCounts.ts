import { player } from './player';

const STORAGE_KEY = 'playCounts';
const COUNT_AFTER_SEC = 30;
const MAX_TICK_DELTA_SEC = 2;
const SAVE_DELAY_MS = 1500;

export interface PlayTally {
  count: number;
  lastMs: number;
}

type Listener = () => void;

class PlayCounts {
  private items: Record<string, PlayTally> = {};
  private loaded = false;
  private listeners: Listener[] = [];
  private saveTimer = 0;
  private armedId: string | null = null;
  private armed = false;
  private listened = 0;
  private lastTickAt = 0;

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const raw: unknown = await window.mr.storageGet(STORAGE_KEY);
    this.items = raw !== null && typeof raw === 'object' ? (raw as Record<string, PlayTally>) : {};
    this.armCurrent();
    this.emit();
  }

  onChange(cb: Listener): () => void {
    this.listeners.push(cb);
    return () => {
      const at = this.listeners.indexOf(cb);
      if (at >= 0) this.listeners.splice(at, 1);
    };
  }

  count(id: string): number {
    return this.items[id]?.count ?? 0;
  }

  lastMs(id: string): number {
    return this.items[id]?.lastMs ?? 0;
  }

  tallies(): Record<string, PlayTally> {
    return this.items;
  }

  private arm(id: string | null): void {
    this.armedId = id;
    this.armed = id !== null;
    this.listened = 0;
    this.lastTickAt = performance.now();
  }

  private armCurrent(): void {
    this.arm(player.currentTrack?.id ?? null);
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  private record(id: string): void {
    const cur = this.items[id] ?? { count: 0, lastMs: 0 };
    this.items[id] = { count: cur.count + 1, lastMs: Date.now() };
    if (this.saveTimer !== 0) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = 0;
      void window.mr.storageSet(STORAGE_KEY, this.items);
    }, SAVE_DELAY_MS);
    this.emit();
  }

  constructor() {
    player.bus.on('trackChanged', ({ track }) => {
      this.arm(track.id);
    });
    player.bus.on('ended', () => {
      this.arm(this.armedId);
    });
    player.bus.on('state', ({ playing }) => {
      if (playing) this.lastTickAt = performance.now();
    });
    player.bus.on('tick', () => {
      if (!this.armed || this.armedId === null || !player.playing) return;
      const now = performance.now();
      const dt = Math.min(MAX_TICK_DELTA_SEC, Math.max(0, (now - this.lastTickAt) / 1000));
      this.lastTickAt = now;
      this.listened += dt;
      if (this.listened >= COUNT_AFTER_SEC) {
        this.armed = false;
        this.record(this.armedId);
      }
    });
    player.bus.on('queue', () => {
      if (this.armedId === null && player.currentTrack !== null) this.armCurrent();
    });
  }
}

export const playCounts = new PlayCounts();
