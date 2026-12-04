import { Bus } from './bus';
import { appBus } from './appBus';
import type { IndexedTrack, LoopMode } from '../../shared/types';

export type PlayerEventMap = {
  tick: { time: number; duration: number };
  state: { playing: boolean };
  loaded: { duration: number };
  ended: Record<string, never>;
  error: { message: string };
  queue: { canPrev: boolean; canNext: boolean };
  queueMutated: Record<string, never>;
  trackChanged: { track: IndexedTrack };
  volume: { volume: number };
  loopMode: { mode: LoopMode };
};

const MEDIA_ERROR_MESSAGES: Record<number, string> = {
  1: 'Loading aborted',
  2: 'Network error while streaming track',
  3: 'Audio decode failed — file may be corrupt or unsupported',
  4: 'Source not supported or unreadable',
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class PlayerService {
  readonly bus = new Bus<PlayerEventMap>();

  private readonly audio: HTMLAudioElement;
  private clockRunning = false;
  private rafHandle = 0;

  private queue: IndexedTrack[] = [];
  private queueIndex = -1;

  private loopMode: LoopMode = 'off';

  private preDuckVolume = 1;
  private preDuckPlaying = false;
  private duckTimer = 0;

  private audioCtx: AudioContext | null = null;
  private analyserNode: AnalyserNode | null = null;
  private freqData: Uint8Array | null = null;
  private timeData: Uint8Array | null = null;
  private floatData: Float32Array | null = null;

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';

    this.audio.addEventListener('loadedmetadata', () => {
      this.startClock();
      this.bus.emit('loaded', { duration: this.duration });
      this.emitTick();
    });
    this.audio.addEventListener('play', () => {
      this.startClock();
      this.bus.emit('state', { playing: true });
    });
    this.audio.addEventListener('pause', () => {
      this.stopClock();
      this.emitTick();
      this.bus.emit('state', { playing: false });
    });
    this.audio.addEventListener('seeked', () => this.emitTick());
    this.audio.addEventListener('ended', () => {
      if (this.loopMode === 'forever') {
        this.seek(0);
        void this.play();
        return;
      }
      if (this.hasNext()) {
        this.next();
        return;
      }
      this.bus.emit('ended', {});
    });
    this.audio.addEventListener('error', () => {
      const code = this.audio.error?.code ?? 0;
      const message =
        MEDIA_ERROR_MESSAGES[code] ?? `Unknown audio error${this.audio.src ? ` (${this.audio.src})` : ''}`;
      this.bus.emit('error', { message });
    });
  }

  get duration(): number {
    return Number.isFinite(this.audio.duration) ? this.audio.duration : 0;
  }

  get currentTime(): number {
    return this.audio.currentTime;
  }

  get playing(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }

  get loop(): LoopMode {
    return this.loopMode;
  }

  setLoopMode(mode: LoopMode): void {
    this.loopMode = mode;
    this.bus.emit('loopMode', { mode });
  }

  get volume(): number {
    return this.audio.volume;
  }

  set volume(value: number) {
    this.audio.volume = clamp(value, 0, 1);
  }

  get currentTrack(): IndexedTrack | null {
    return this.queue[this.queueIndex] ?? null;
  }

  get queueTracks(): readonly IndexedTrack[] {
    return this.queue;
  }

  get queuePosition(): number {
    return this.queueIndex;
  }

  get queueIndexAt(): number {
    return this.queueIndex;
  }

  get queueIds(): string[] {
    return this.queue.map((t) => t.id);
  }

  hasNext(): boolean {
    return this.queueIndex >= 0 && this.queueIndex < this.queue.length - 1;
  }

  hasPrev(): boolean {
    return this.queueIndex > 0 || (this.queueIndex === 0 && this.currentTime > 3);
  }

  setContext(tracks: readonly IndexedTrack[], startIndex: number): void {
    this.queue = [...tracks];
    this.playFrom(startIndex);
  }

  restoreContext(tracks: readonly IndexedTrack[], index: number, position: number): void {
    const track = tracks[index];
    if (track === undefined) return;
    this.queue = [...tracks];
    this.queueIndex = index;
    this.load(mediaUrlOf(track));
    if (position > 0) {
      const onMeta = (): void => {
        this.audio.removeEventListener('loadedmetadata', onMeta);
        this.seek(position);
      };
      this.audio.addEventListener('loadedmetadata', onMeta);
    }
    appBus.emit('track-selected', { track });
    this.emitQueueState();
    this.bus.emit('trackChanged', { track });
  }

  playSingle(track: IndexedTrack): void {
    const existingAt = this.queue.findIndex((t) => t.id === track.id);
    if (existingAt >= 0 && existingAt === this.queueIndex) {
      this.playFrom(this.queueIndex);
      return;
    }
    if (existingAt >= 0) {
      this.queue.splice(existingAt, 1);
      if (existingAt < this.queueIndex) this.queueIndex -= 1;
    }
    this.queue.splice(this.queueIndex + 1, 0, track);
    this.playFrom(this.queueIndex + 1);
  }

  setVolume(value: number): void {
    this.volume = clamp(value, 0, 1);
    this.bus.emit('volume', { volume: this.volume });
  }

  duckOut(ms = 1000): void {
    if (this.duckTimer !== 0) {
      window.clearInterval(this.duckTimer);
      this.duckTimer = 0;
    }
    if (this.currentTrack === null) return;
    const from = this.audio.volume;
    this.preDuckVolume = from;
    this.preDuckPlaying = !this.audio.paused;
    const t0 = performance.now();
    this.duckTimer = window.setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      this.audio.volume = from * (1 - k);
      if (k >= 1) {
        window.clearInterval(this.duckTimer);
        this.duckTimer = 0;
        this.pause();
        this.audio.volume = this.preDuckVolume;
      }
    }, 30);
  }

  duckIn(ms = 1000): void {
    if (this.duckTimer !== 0) {
      window.clearInterval(this.duckTimer);
      this.duckTimer = 0;
    }
    if (this.currentTrack === null) return;
    const target = this.preDuckVolume;
    this.audio.volume = 0;
    if (this.preDuckPlaying) void this.play();
    const t0 = performance.now();
    this.duckTimer = window.setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      this.audio.volume = target * k;
      if (k >= 1) {
        window.clearInterval(this.duckTimer);
        this.duckTimer = 0;
        this.audio.volume = target;
      }
    }, 30);
  }

  playFrom(index: number): void {
    const track = this.queue[index];
    if (track === undefined) return;
    this.queueIndex = index;
    this.load(mediaUrlOf(track));
    void this.play();
    appBus.emit('track-selected', { track });
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
    this.bus.emit('trackChanged', { track });
  }

  next(): void {
    if (this.hasNext()) this.playFrom(this.queueIndex + 1);
  }

  prev(): void {
    if (this.currentTime > 3) {
      this.seek(0);
      return;
    }
    if (this.queueIndex > 0) this.playFrom(this.queueIndex - 1);
    else this.seek(0);
  }

  getUpcoming(): IndexedTrack[] {
    return this.queue.slice(this.queueIndex + 1);
  }

  removeUpcoming(offset: number): void {
    if (!Number.isInteger(offset) || offset < 0) return;
    const index = this.queueIndex + 1 + offset;
    if (index >= this.queue.length) return;
    this.queue.splice(index, 1);
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  purgePlayed(trackId: string): void {
    let removed = false;
    for (let i = this.queueIndex - 1; i >= 0; i--) {
      if (this.queue[i]?.id === trackId) {
        this.queue.splice(i, 1);
        this.queueIndex -= 1;
        removed = true;
      }
    }
    if (removed) {
      this.emitQueueState();
      this.bus.emit('queueMutated', {});
    }
  }

  purgeAllPlayed(): void {
    if (this.queueIndex <= 0) return;
    this.queue.splice(0, this.queueIndex);
    this.queueIndex = 0;
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  clearQueueExceptCurrent(): void {
    if (this.queue.length === 0) return;
    if (this.queueIndex < 0) {
      this.queue = [];
    } else {
      const current = this.queue[this.queueIndex];
      this.queue = current !== undefined ? [current] : [];
      this.queueIndex = 0;
    }
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  moveTrack(from: number, gap: number): void {
    const n = this.queue.length;
    if (!Number.isInteger(from) || from < 0 || from >= n) return;
    if (!Number.isInteger(gap)) return;
    const target = clamp(gap, 0, n);
    if (target === from || target === from + 1) return;
    const removed = this.queue.splice(from, 1)[0];
    if (removed === undefined) return;
    const insertAt = clamp(target > from ? target - 1 : target, 0, this.queue.length);
    this.queue.splice(insertAt, 0, removed);
    if (from === this.queueIndex) {
      this.queueIndex = insertAt;
    } else {
      if (from < this.queueIndex) this.queueIndex -= 1;
      if (insertAt <= this.queueIndex) this.queueIndex += 1;
    }
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  dropTrack(trackId: string, keepCursor: boolean): void {
    const cursor = this.queue[this.queueIndex];
    const cursorMatches = cursor !== undefined && cursor.id === trackId;
    if (cursorMatches && keepCursor) return;
    if (!this.queue.some((t) => t.id === trackId)) return;
    const removedBefore = this.queue
      .slice(0, Math.max(this.queueIndex, 0))
      .filter((t) => t.id === trackId).length;
    this.queue = this.queue.filter((t) => t.id !== trackId);
    if (cursorMatches) {
      if (this.queue.length === 0) {
        this.queueIndex = -1;
        this.audio.pause();
        this.audio.removeAttribute('src');
        this.audio.load();
        this.emitTick();
        this.emitQueueState();
        this.bus.emit('queueMutated', {});
        return;
      }
      this.queueIndex = Math.min(Math.max(removedBefore, 0), this.queue.length - 1);
      this.playFrom(this.queueIndex);
      return;
    }
    if (removedBefore > 0) this.queueIndex = Math.max(0, this.queueIndex - removedBefore);
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  removeCurrent(): void {
    if (this.queueIndex < 0 || this.queueIndex >= this.queue.length) return;
    this.queue.splice(this.queueIndex, 1);
    if (this.queueIndex < this.queue.length) {
      this.playFrom(this.queueIndex);
      return;
    }
    this.queueIndex = -1;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.emitTick();
    this.emitQueueState();
    this.bus.emit('state', { playing: false });
    this.bus.emit('queueMutated', {});
  }

  playUpcoming(offset: number): void {
    if (!Number.isInteger(offset) || offset < 0) return;
    const index = this.queueIndex + 1 + offset;
    if (index < this.queue.length) this.playFrom(index);
  }

  jumpUpcoming(offset: number): void {
    if (!Number.isInteger(offset) || offset < 0 || this.queueIndex < 0) return;
    const target = this.queueIndex + 1 + offset;
    if (target >= this.queue.length) return;
    const skipped = offset > 0 ? this.queue.splice(this.queueIndex + 1, offset) : [];
    if (skipped.length > 0) this.queue.splice(this.queueIndex + 2, 0, ...skipped);
    this.playFrom(this.queueIndex + 1);
  }

  moveUpcoming(fromOffset: number, toOffset: number): void {
    const base = this.queueIndex + 1;
    if (
      !Number.isInteger(fromOffset) ||
      !Number.isInteger(toOffset) ||
      fromOffset < 0 ||
      base >= this.queue.length
    ) {
      return;
    }
    const from = clamp(base + fromOffset, base, this.queue.length - 1);
    const target = clamp(base + toOffset, base, this.queue.length);
    if (target === from || target === from + 1) return;
    const removed = this.queue.splice(from, 1)[0];
    if (removed === undefined) return;
    const insertAt = clamp(target > from ? target - 1 : target, base, this.queue.length);
    this.queue.splice(insertAt, 0, removed);
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  appendToQueue(track: IndexedTrack): void {
    this.queue.push(track);
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  insertUpcoming(track: IndexedTrack, offset = 0): void {
    if (!Number.isInteger(offset) || offset < 0) return;
    this.queue.splice(this.queueIndex + 1 + offset, 0, track);
    this.emitQueueState();
    this.bus.emit('queueMutated', {});
  }

  load(mediaUrl: string): void {
    this.stopClock();
    this.audio.pause();
    this.audio.src = mediaUrl;
    this.audio.load();
  }

  async play(): Promise<void> {
    try {
      this.ensureGraph();
      if (this.audioCtx !== null) {
        await this.audioCtx.resume().catch(() => undefined);
      }
      await this.audio.play();
    } catch (err) {
      this.bus.emit('error', { message: `Playback refused: ${String(err)}` });
    }
  }

  pause(): void {
    this.audio.pause();
  }

  toggle(): void {
    if (this.playing) {
      this.pause();
    } else {
      void this.play();
    }
  }

  seek(timeSeconds: number): void {
    if (!Number.isFinite(timeSeconds)) return;
    const max = this.duration > 0 ? this.duration : 0;
    this.audio.currentTime = clamp(timeSeconds, 0, max);
    this.emitTick();
  }

  bands(): { bass: number; mid: number; treble: number } {
    const analyser = this.ensureGraph();
    if (analyser === null || this.freqData === null || this.timeData === null) {
      return { bass: 0, mid: 0, treble: 0 };
    }
    analyser.getByteFrequencyData(this.freqData as Uint8Array<ArrayBuffer>);
    analyser.getByteTimeDomainData(this.timeData as Uint8Array<ArrayBuffer>);

    let bassSum = 0;
    for (let i = 1; i <= 10; i++) bassSum += this.freqData[i] ?? 0;
    let midSum = 0;
    for (let i = 11; i <= 85; i++) midSum += this.freqData[i] ?? 0;
    let trebleSum = 0;
    for (let i = 86; i <= 340; i++) trebleSum += this.freqData[i] ?? 0;

    return {
      bass: bassSum / (10 * 255),
      mid: midSum / (75 * 255),
      treble: trebleSum / (255 * 255),
    };
  }

  spectrum(): Uint8Array | null {
    const analyser = this.ensureGraph();
    if (analyser === null || this.freqData === null) return null;
    analyser.getByteFrequencyData(this.freqData as Uint8Array<ArrayBuffer>);
    return this.freqData;
  }

  floatSpectrum(): { data: Float32Array; binHz: number } | null {
    const analyser = this.ensureGraph();
    if (analyser === null || this.floatData === null) return null;
    analyser.getFloatFrequencyData(this.floatData as Float32Array<ArrayBuffer>);
    return { data: this.floatData, binHz: analyser.context.sampleRate / analyser.fftSize };
  }

  waveform(): Uint8Array | null {
    const analyser = this.ensureGraph();
    if (analyser === null || this.freqData === null) return null;
    analyser.getByteFrequencyData(this.freqData as Uint8Array<ArrayBuffer>);
    return this.freqData;
  }

  private ensureGraph(): AnalyserNode | null {
    if (this.analyserNode !== null) return this.analyserNode;
    try {
      const ctx = new AudioContext();
      const source = ctx.createMediaElementSource(this.audio);
      const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.35;
      source.connect(analyser);
      analyser.connect(ctx.destination);
      this.audioCtx = ctx;
      this.analyserNode = analyser;
      this.freqData = new Uint8Array(analyser.frequencyBinCount);
      this.timeData = new Uint8Array(analyser.frequencyBinCount);
      this.floatData = new Float32Array(analyser.frequencyBinCount);
      void ctx.resume();
    } catch {
      this.analyserNode = null;
    }
    return this.analyserNode;
  }

  private emitQueueState(): void {
    this.bus.emit('queue', { canPrev: this.hasPrev(), canNext: this.hasNext() });
  }

  private snapshot(): PlayerEventMap['tick'] {
    return { time: this.currentTime, duration: this.duration };
  }

  private emitTick(): void {
    this.bus.emit('tick', this.snapshot());
  }

  private startClock(): void {
    if (this.clockRunning) return;
    this.clockRunning = true;
    const loop = (): void => {
      if (!this.clockRunning) return;
      this.emitTick();
      this.rafHandle = requestAnimationFrame(loop);
    };
    this.rafHandle = requestAnimationFrame(loop);
  }

  private stopClock(): void {
    this.clockRunning = false;
    cancelAnimationFrame(this.rafHandle);
  }
}

function mediaUrlOf(track: IndexedTrack): string {
  return `media://local/${encodeURIComponent(track.absPath)}`;
}

export const player = new PlayerService();

(window as unknown as Record<string, unknown>).__player = {
  playing: () => player.playing,
  currentId: () => player.currentTrack?.id ?? null,
  queueIds: () => player.queueIds,
  queueIndex: () => player.queueIndexAt,
  audioVolume: () => player.volume,
  setVolume: (v: number) => player.setVolume(v),
  pause: () => player.pause(),
  play: () => void player.play(),
  duckOut: (ms?: number) => player.duckOut(ms),
  duckIn: (ms?: number) => player.duckIn(ms),
};

export function mediaUrl(absPath: string): string {
  return `media://local/${encodeURIComponent(absPath)}`;
}
