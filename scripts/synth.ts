/** A tiny drum machine. Everything it plays is generated, so there are no samples to license. */

export type Pattern = Partial<Record<"kick" | "snare" | "hat", string>>;

export interface LoopOptions {
  bpm: number;
  bars: number;
  sampleRate?: number;
  /** One character per sixteenth note, `x` is a hit. */
  pattern: Pattern;
  /** Adds a bass note under every kick, in Hz. */
  bass?: number;
}

export const PATTERNS = {
  house: { kick: "x...x...x...x...", snare: "....x.......x...", hat: "..x...x...x...x." },
  boomBap: { kick: "x.....x...x.....", snare: "....x.......x...", hat: "x.x.x.x.x.x.x.x." },
  rock: { kick: "x.......x.x.....", snare: "....x.......x...", hat: "x.x.x.x.x.x.x.x." },
  drumAndBass: { kick: "x.........x.....", snare: "....x.......x...", hat: "x.x.x.x.x.x.x.x." },
} satisfies Record<string, Pattern>;

export function drumLoop(o: LoopOptions): Float32Array {
  const rate = o.sampleRate ?? 44_100;
  const step = (60 / o.bpm / 4) * rate;
  const out = new Float32Array(Math.round(step * 16 * o.bars));
  const noise = randomNoise(7);
  for (let bar = 0; bar < o.bars; bar++) {
    for (let s = 0; s < 16; s++) {
      const at = Math.round((bar * 16 + s) * step);
      if (o.pattern.kick?.[s] === "x") {
        kick(out, at, rate);
        if (o.bass) tone(out, at, rate, o.bass, 0.25, 0.22);
      }
      if (o.pattern.snare?.[s] === "x") burst(out, at, rate, noise, 0.16, 0.5, 190);
      if (o.pattern.hat?.[s] === "x") burst(out, at, rate, noise, 0.035, 0.18, 0);
    }
  }
  // Leave headroom, as a producer would.
  let top = 0;
  for (const v of out) top = Math.max(top, Math.abs(v));
  if (top > 0) for (let i = 0; i < out.length; i++) out[i] = ((out[i] as number) / top) * 0.89;
  return out;
}

export function sine(hz: number, seconds: number, level = 0.5, rate = 44_100): Float32Array {
  const out = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < out.length; i++) out[i] = level * Math.sin((2 * Math.PI * hz * i) / rate);
  return out;
}

function kick(out: Float32Array, at: number, rate: number): void {
  let phase = 0;
  for (let i = 0; i < rate * 0.3 && at + i < out.length; i++) {
    const t = i / rate;
    phase += (2 * Math.PI * (48 + 110 * Math.exp(-t * 32))) / rate;
    out[at + i] = (out[at + i] as number) + Math.sin(phase) * Math.exp(-t * 11);
  }
}

function tone(out: Float32Array, at: number, rate: number, hz: number, seconds: number, level: number): void {
  for (let i = 0; i < rate * seconds && at + i < out.length; i++) {
    const t = i / rate;
    const fade = Math.min(1, t * 200) * (1 - t / seconds);
    out[at + i] = (out[at + i] as number) + level * fade * Math.sin(2 * Math.PI * hz * t);
  }
}

function burst(out: Float32Array, at: number, rate: number, noise: () => number, seconds: number, level: number, body: number): void {
  let last = 0;
  for (let i = 0; i < rate * seconds && at + i < out.length; i++) {
    const t = i / rate;
    const n = noise();
    const bright = n - last; // a crude high-pass keeps the hats out of the kick's way
    last = n;
    const hum = body ? 0.6 * Math.sin(2 * Math.PI * body * t) : 0;
    out[at + i] = (out[at + i] as number) + level * Math.exp((-t * 5) / seconds) * (bright + hum);
  }
}

/** The same noise every time, so the generated files and their hashes never change. */
function randomNoise(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4_294_967_296) * 2 - 1;
  };
}

export interface WavOptions {
  sampleRate?: number;
  bits?: 8 | 16 | 24 | 32;
  float?: boolean;
  /** Use the "extensible" header that some editors write. */
  extensible?: boolean;
  /** Extra sections before the audio, as editors add for tags and cue points. */
  before?: { id: string; bytes: Uint8Array }[];
  after?: { id: string; bytes: Uint8Array }[];
  /** Write this as the length of the audio, to imitate a recorder that was cut off. */
  claimedSize?: number;
}

/** Writes one Float32Array per channel as a WAV file. */
export function wav(channels: Float32Array[], o: WavOptions = {}): Uint8Array<ArrayBuffer> {
  const rate = o.sampleRate ?? 44_100;
  const bits = o.float ? 32 : (o.bits ?? 16);
  const first = channels[0] ?? new Float32Array(0);
  const step = bits / 8;
  const data = new DataView(new ArrayBuffer(first.length * channels.length * step));
  let at = 0;
  for (let i = 0; i < first.length; i++) {
    for (const ch of channels) {
      const v = Math.max(-1, Math.min(1, ch[i] as number));
      if (o.float) data.setFloat32(at, ch[i] as number, true);
      else if (bits === 8) data.setUint8(at, Math.min(255, Math.round(v * 128) + 128));
      else if (bits === 16) data.setInt16(at, Math.min(32767, Math.round(v * 32768)), true);
      else if (bits === 24) {
        const n = Math.min(8_388_607, Math.round(v * 8_388_608));
        data.setUint16(at, n & 0xffff, true);
        data.setInt8(at + 2, n >> 16);
      } else data.setInt32(at, Math.min(2_147_483_647, Math.round(v * 2_147_483_648)), true);
      at += step;
    }
  }

  const code = o.float ? 3 : 1;
  const fmt = new DataView(new ArrayBuffer(o.extensible ? 40 : 16));
  fmt.setUint16(0, o.extensible ? 0xfffe : code, true);
  fmt.setUint16(2, channels.length, true);
  fmt.setUint32(4, rate, true);
  fmt.setUint32(8, rate * channels.length * step, true);
  fmt.setUint16(12, channels.length * step, true);
  fmt.setUint16(14, bits, true);
  if (o.extensible) {
    fmt.setUint16(16, 22, true);
    fmt.setUint16(18, bits, true);
    fmt.setUint16(24, code, true);
  }

  const parts = [
    ...(o.before ?? []).map((c) => section(c.id, c.bytes)),
    section("fmt ", new Uint8Array(fmt.buffer)),
    section("data", new Uint8Array(data.buffer), o.claimedSize),
    ...(o.after ?? []).map((c) => section(c.id, c.bytes)),
  ];
  const size = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(12 + size);
  const head = new DataView(out.buffer);
  put(head, 0, "RIFF");
  head.setUint32(4, 4 + size, true);
  put(head, 8, "WAVE");
  let pos = 12;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function section(id: string, bytes: Uint8Array, claimed?: number): Uint8Array {
  const out = new Uint8Array(8 + bytes.length + (bytes.length & 1));
  const view = new DataView(out.buffer);
  put(view, 0, id);
  view.setUint32(4, claimed ?? bytes.length, true);
  out.set(bytes, 8);
  return out;
}

function put(view: DataView, at: number, text: string): void {
  for (let i = 0; i < 4; i++) view.setUint8(at + i, text.charCodeAt(i));
}
