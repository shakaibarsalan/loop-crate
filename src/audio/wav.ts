/** The file can't be analysed, and trying again won't change that. */
export class UnsupportedAudio extends Error {
  override name = "UnsupportedAudio";
}

export interface WavFormat {
  sampleRate: number;
  channels: number;
  bits: 8 | 16 | 24 | 32;
  float: boolean;
}

/** One block of decoded audio. */
export interface Block {
  /** The average of all channels. Only valid until the next block, because the memory is used again. */
  mono: Float32Array;
  /** The loudest single sample in any channel. */
  peak: number;
  /** Sum of squares over every channel, for RMS. */
  energy: number;
}

const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe;
/** A format chunk is 16 to 40 bytes. Anything far beyond that is a broken file. */
const MAX_FMT = 1024;

/**
 * Reads a WAV file as it arrives, in chunks of any size.
 *
 * Nothing is kept except the current chunk header and at most one half-received frame, so a
 * 90 MB file needs no more memory than a 90 KB one. That matters in a Worker, which has 128 MB.
 */
export class WavReader {
  format: WavFormat | null = null;
  frames = 0;

  private carry: Uint8Array = new Uint8Array(0);
  private scratch = new Float32Array(0);
  private stage: "riff" | "chunk" | "fmt" | "skip" | "data" | "done" = "riff";
  /** Bytes left in the chunk being read. */
  private left = 0;
  private readonly onBlock: (block: Block, format: WavFormat) => void;

  constructor(onBlock: (block: Block, format: WavFormat) => void) {
    this.onBlock = onBlock;
  }

  push(input: Uint8Array): void {
    let bytes = input;
    if (this.carry.length > 0) {
      bytes = new Uint8Array(this.carry.length + input.length);
      bytes.set(this.carry);
      bytes.set(input, this.carry.length);
    }
    const used = this.consume(bytes);
    // slice, not subarray: a view would keep the whole network chunk alive.
    this.carry = bytes.slice(used);
  }

  end(): void {
    if (this.stage === "riff") throw new UnsupportedAudio("This is not a WAV file.");
    if (!this.format) throw new UnsupportedAudio("The WAV file has no format section.");
    if (this.frames === 0) throw new UnsupportedAudio("The WAV file has no audio in it.");
  }

  private consume(bytes: Uint8Array): number {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 0;
    for (;;) {
      const have = bytes.length - at;
      switch (this.stage) {
        case "riff": {
          if (have < 12) return at;
          if (tag(view, at) !== "RIFF" || tag(view, at + 8) !== "WAVE") {
            throw new UnsupportedAudio("This is not a WAV file.");
          }
          at += 12;
          this.stage = "chunk";
          break;
        }
        case "chunk": {
          if (have < 8) return at;
          const id = tag(view, at);
          const size = view.getUint32(at + 4, true);
          at += 8;
          if (id === "fmt ") {
            if (size < 16 || size > MAX_FMT) throw new UnsupportedAudio("The WAV format section is damaged.");
            this.left = size;
            this.stage = "fmt";
          } else if (id === "data") {
            if (!this.format) throw new UnsupportedAudio("The WAV file has audio before its format section.");
            // Recorders that were cut off leave 0 or 0xFFFFFFFF here. Read to the end of the file then.
            this.left = size === 0 || size === 0xffffffff ? Number.POSITIVE_INFINITY : size;
            this.stage = "data";
          } else {
            this.left = size + (size & 1); // chunks are padded to an even length
            this.stage = "skip";
          }
          break;
        }
        case "fmt": {
          if (have < this.left) return at;
          this.format = readFormat(view, at, this.left);
          at += this.left;
          if (this.left & 1) this.left = 1, this.stage = "skip";
          else this.stage = "chunk";
          break;
        }
        case "skip": {
          const n = Math.min(have, this.left);
          at += n;
          this.left -= n;
          if (this.left > 0) return at;
          this.stage = "chunk";
          break;
        }
        case "data": {
          const format = this.format as WavFormat;
          const frameBytes = (format.bits / 8) * format.channels;
          const n = Math.floor(Math.min(have, this.left) / frameBytes);
          if (n > 0) {
            if (this.scratch.length < n) this.scratch = new Float32Array(n);
            this.onBlock(decode(view, at, format, this.scratch.subarray(0, n)), format);
            this.frames += n;
            at += n * frameBytes;
            this.left -= n * frameBytes;
          }
          if (this.left < frameBytes) {
            // Only the first data chunk counts. What follows is metadata (cue points, tags).
            this.stage = "done";
            break;
          }
          return at;
        }
        case "done":
          return bytes.length;
      }
    }
  }
}

function tag(view: DataView, at: number): string {
  return String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
}

function readFormat(view: DataView, at: number, size: number): WavFormat {
  let code = view.getUint16(at, true);
  const channels = view.getUint16(at + 2, true);
  const sampleRate = view.getUint32(at + 4, true);
  const bits = view.getUint16(at + 14, true);
  // "Extensible" files keep the real format code in the first two bytes of a GUID.
  if (code === EXTENSIBLE && size >= 40) code = view.getUint16(at + 24, true);

  const float = code === FLOAT;
  const known = float ? bits === 32 : code === PCM && (bits === 8 || bits === 16 || bits === 24 || bits === 32);
  if (!known) throw new UnsupportedAudio(`This kind of WAV isn't supported (format ${code}, ${bits} bits).`);
  if (channels < 1 || channels > 32) throw new UnsupportedAudio(`${channels} channels is not a WAV this can read.`);
  if (sampleRate < 4000 || sampleRate > 768_000) throw new UnsupportedAudio(`${sampleRate} Hz is not a usable sample rate.`);
  return { sampleRate, channels, bits: bits as WavFormat["bits"], float };
}

/** Decodes as many frames as fit in `mono`. */
function decode(view: DataView, start: number, f: WavFormat, mono: Float32Array): Block {
  const step = f.bits / 8;
  const read = sampleReader(view, f);
  let at = start;
  let peak = 0;
  let energy = 0;
  for (let i = 0; i < mono.length; i++) {
    let sum = 0;
    for (let c = 0; c < f.channels; c++) {
      const s = read(at);
      at += step;
      sum += s;
      const size = s < 0 ? -s : s;
      if (size > peak) peak = size;
      energy += s * s;
    }
    mono[i] = sum / f.channels;
  }
  return { mono, peak, energy };
}

function sampleReader(view: DataView, f: WavFormat): (at: number) => number {
  if (f.float) {
    // Float files can hold NaN or infinity after a bad export. One of those would poison every number after it.
    return (at) => {
      const s = view.getFloat32(at, true);
      return Number.isFinite(s) ? s : 0;
    };
  }
  switch (f.bits) {
    case 8:
      return (at) => (view.getUint8(at) - 128) / 128; // 8-bit WAV is unsigned
    case 16:
      return (at) => view.getInt16(at, true) / 32768;
    case 24:
      return (at) => (view.getUint16(at, true) | (view.getInt8(at + 2) << 16)) / 8_388_608;
    case 32:
      return (at) => view.getInt32(at, true) / 2_147_483_648;
  }
}
