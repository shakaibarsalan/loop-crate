/**
 * Builds the picture of a waveform while the audio streams past.
 *
 * The length isn't known up front (headers lie), so buckets start one sample wide. When they run
 * out, neighbours are merged and every bucket covers twice as much. Memory stays at
 * `2 * columns` pairs whether the file lasts one second or one hour.
 */
export class PeakBuilder {
  private readonly size: number;
  private readonly lo: Float32Array;
  private readonly hi: Float32Array;
  private filled = 0;
  private perBucket = 1;
  private inBucket = 0;
  private curLo = Number.POSITIVE_INFINITY;
  private curHi = Number.NEGATIVE_INFINITY;
  readonly columns: number;

  constructor(columns: number) {
    this.columns = columns;
    this.size = columns * 2;
    this.lo = new Float32Array(this.size);
    this.hi = new Float32Array(this.size);
  }

  push(samples: Float32Array): void {
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i] as number;
      if (s < this.curLo) this.curLo = s;
      if (s > this.curHi) this.curHi = s;
      if (++this.inBucket === this.perBucket) this.close();
    }
  }

  /** Pairs of (lowest, highest) per column, each from -127 to 127. */
  finish(): Int8Array {
    if (this.inBucket > 0) this.close();
    const out = new Int8Array(this.columns * 2);
    if (this.filled === 0) return out;
    for (let c = 0; c < this.columns; c++) {
      const from = Math.floor((c * this.filled) / this.columns);
      const to = Math.max(from + 1, Math.ceil(((c + 1) * this.filled) / this.columns));
      let lo = Number.POSITIVE_INFINITY;
      let hi = Number.NEGATIVE_INFINITY;
      for (let b = from; b < to; b++) {
        lo = Math.min(lo, this.lo[b] as number);
        hi = Math.max(hi, this.hi[b] as number);
      }
      out[c * 2] = toByte(lo);
      out[c * 2 + 1] = toByte(hi);
    }
    return out;
  }

  private close(): void {
    this.lo[this.filled] = this.curLo;
    this.hi[this.filled] = this.curHi;
    this.filled++;
    this.inBucket = 0;
    this.curLo = Number.POSITIVE_INFINITY;
    this.curHi = Number.NEGATIVE_INFINITY;
    if (this.filled === this.size) this.fold();
  }

  private fold(): void {
    for (let i = 0; i < this.columns; i++) {
      this.lo[i] = Math.min(this.lo[i * 2] as number, this.lo[i * 2 + 1] as number);
      this.hi[i] = Math.max(this.hi[i * 2] as number, this.hi[i * 2 + 1] as number);
    }
    this.filled = this.columns;
    this.perBucket *= 2;
  }
}

function toByte(v: number): number {
  return Math.round(Math.max(-1, Math.min(1, v)) * 127);
}
