import type { SampleJson } from "./api.ts";

/** Up to this length a sample is decoded whole and loops without a gap. Longer ones stream. */
const GAPLESS_UP_TO = 30;
/** Decoded audio is ten times the size of the file, so only the last few are kept. */
const KEEP_DECODED = 12;

export interface PlayerState {
  id: string | null;
  playing: boolean;
  loading: boolean;
  loop: boolean;
  error: string | null;
}

/**
 * Plays one sample at a time.
 *
 * An <audio> element leaves a short silence each time it starts over, which ruins a drum loop.
 * Web Audio joins the end to the start on the exact sample, but needs the whole file first. So short
 * samples go through Web Audio, and long recordings through <audio>, which starts right away.
 */
export class Player {
  state: PlayerState = { id: null, playing: false, loading: false, loop: true, error: null };

  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private buffer: AudioBuffer | null = null;
  private readonly decoded = new Map<string, AudioBuffer>();
  private readonly element = new Audio();
  private readonly listeners = new Set<() => void>();
  /** Where in the sample playback began, and when that was on the audio clock. */
  private offset = 0;
  private startedAt = 0;
  /** Counts requests, so that a slow download can't start over something newer. */
  private turn = 0;

  constructor() {
    this.element.preload = "none";
    this.element.onended = () => this.stop();
    this.element.onplaying = () => this.set({ loading: false });
    this.element.onwaiting = () => this.set({ loading: true });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  snapshot = (): PlayerState => this.state;

  toggle(sample: SampleJson): void {
    if (this.state.id === sample.id && this.state.playing) this.pause();
    else void this.play(sample, this.state.id === sample.id ? this.position() : 0);
  }

  /** `at` goes from 0 to 1. */
  async play(sample: SampleJson, at = 0): Promise<void> {
    const turn = ++this.turn;
    this.silence();
    this.offset = at * (sample.seconds ?? 0);
    this.set({ id: sample.id, playing: true, loading: true, error: null });
    try {
      if ((sample.seconds ?? 0) <= GAPLESS_UP_TO) {
        // Browsers only allow sound that starts from a click or a key, so this has to come before any await.
        this.context ??= new AudioContext({ latencyHint: "interactive" });
        void this.context.resume();
        const buffer = await this.decode(sample, this.context);
        if (turn !== this.turn) return;
        this.start(buffer, this.context);
        this.set({ loading: false });
      } else {
        this.buffer = null;
        if (!this.element.src.endsWith(sample.audio)) this.element.src = sample.audio;
        this.element.currentTime = this.offset;
        this.element.loop = this.state.loop;
        await this.element.play();
      }
    } catch (error) {
      if (turn !== this.turn || (error as Error).name === "AbortError") return;
      this.silence();
      this.set({ playing: false, loading: false, error: "This sample couldn't be played." });
    }
  }

  pause(): void {
    this.turn++;
    this.offset = this.position() * this.length();
    this.silence();
    this.set({ playing: false, loading: false });
  }

  stop(): void {
    this.turn++;
    this.offset = 0;
    this.silence();
    this.set({ playing: false, loading: false });
  }

  setLoop(loop: boolean): void {
    // A source that has gone round a few times would stop at once if looping were switched off with
    // its start time left as it was, because by the clock it is long past its end.
    if (this.buffer && this.context && this.state.playing && !this.state.loading) {
      this.offset = this.position() * this.buffer.duration;
      this.set({ loop });
      this.start(this.buffer, this.context);
    } else this.set({ loop });
    this.element.loop = loop;
  }

  /** From 0 to 1. Cheap enough to call on every frame. */
  position(): number {
    const length = this.length();
    if (length === 0) return 0;
    let seconds = this.offset;
    if (this.state.playing && !this.state.loading) {
      if (!this.buffer) seconds = this.element.currentTime;
      else if (this.context) seconds += Math.max(0, this.context.currentTime - this.startedAt);
    }
    return this.state.loop ? (seconds % length) / length : Math.min(seconds / length, 1);
  }

  private length(): number {
    return this.buffer?.duration ?? (Number.isFinite(this.element.duration) ? this.element.duration : 0);
  }

  private start(buffer: AudioBuffer, context: AudioContext): void {
    this.silence();
    const source = new AudioBufferSourceNode(context, { buffer, loop: this.state.loop });
    source.connect(context.destination);
    source.onended = () => this.source === source && this.stop();
    source.start(0, this.offset % buffer.duration);
    this.startedAt = context.currentTime;
    this.source = source;
    this.buffer = buffer;
  }

  private silence(): void {
    const source = this.source;
    this.source = null; // first, so that its "ended" event is ignored
    source?.stop();
    source?.disconnect();
    this.element.pause();
  }

  private async decode(sample: SampleJson, context: AudioContext): Promise<AudioBuffer> {
    let buffer = this.decoded.get(sample.id);
    if (!buffer) {
      const response = await fetch(sample.audio);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      buffer = await context.decodeAudioData(await response.arrayBuffer());
    }
    // Taken out and put back, so that the least recently played one is always first.
    this.decoded.delete(sample.id);
    this.decoded.set(sample.id, buffer);
    for (const id of this.decoded.keys()) {
      if (this.decoded.size <= KEEP_DECODED) break;
      this.decoded.delete(id);
    }
    return buffer;
  }

  private set(change: Partial<PlayerState>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}
