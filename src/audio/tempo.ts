/** Steps of the loudness curve per second. 10 ms is short enough to place a drum hit. */
const RATE = 100;
/** Two minutes is plenty to hear a tempo, and it caps the memory. */
const MAX_STEPS = 120 * RATE;
const SLOWEST = 60;
const FASTEST = 200;
/** Below this nothing repeats, so there is no tempo to report (a pad, a voice, a single hit). */
const MIN_CONFIDENCE = 0.25;
/** How far the exact length of a loop may move the estimate. */
const SNAP = 0.01;

/** Follows how loud the audio is over time, then looks for the beat in it. */
export class TempoFinder {
  private readonly hop: number;
  private readonly curve: number[] = [];
  private sum = 0;
  private count = 0;

  constructor(sampleRate: number) {
    this.hop = Math.round(sampleRate / RATE);
  }

  push(samples: Float32Array): void {
    if (this.curve.length >= MAX_STEPS) return;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i] as number;
      this.sum += s * s;
      if (++this.count === this.hop) {
        // Loudness follows roughly the cube root of power. A log scale would let a quiet hi-hat count as much as a kick.
        this.curve.push(Math.cbrt(this.sum / this.hop));
        this.sum = 0;
        this.count = 0;
        if (this.curve.length >= MAX_STEPS) return;
      }
    }
  }

  /** Beats per minute, or null when the sound has no steady beat. `seconds` is the exact length of the file. */
  finish(seconds: number): number | null {
    const hits = onsets(this.curve);
    // Even the fastest beat has to come round twice, otherwise nothing has repeated yet.
    if (hits.length < (2 * RATE * 60) / FASTEST) return null;
    const estimate = strongestBeat(hits, seconds);
    if (estimate === null) return null;
    return Math.round(snapToLength(estimate, seconds) * 10) / 10;
  }
}

/** Rises in loudness. Decays are dropped: a hit starts fast and fades slowly, and only the start marks time. */
function onsets(curve: number[]): Float32Array {
  const out = new Float32Array(curve.length);
  for (let i = 0; i < curve.length; i++) {
    const before = i === 0 ? 0 : (curve[i - 1] as number);
    out[i] = Math.max(0, (curve[i] as number) - before);
  }
  const mean = out.reduce((a, b) => a + b, 0) / (out.length || 1);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) - mean;
  return out;
}

function strongestBeat(x: Float32Array, seconds: number): number | null {
  const whole = correlate(x, 0);
  if (whole <= 0) return null;
  const cache = new Map<number, number>();
  /** How well the curve matches itself `lag` steps later, from 0 to about 1. */
  const match = (lag: number): number => {
    let v = cache.get(lag);
    if (v === undefined) cache.set(lag, (v = Math.max(0, correlate(x, lag) / whole)));
    return v;
  };
  const near = (lag: number): number => Math.max(match(lag - 1), match(lag), match(lag + 1));

  let best = 0;
  let bestScore = 0;
  const longest = Math.min((RATE * 60) / SLOWEST, Math.floor(x.length / 2));
  for (let lag = (RATE * 60) / FASTEST; lag <= longest; lag++) {
    const bpm = (RATE * 60) / lag;
    // Syncopated drums repeat after one and a half beats too. Only the real beat also lines up with the
    // half bar and the whole bar, so those count more than the beat itself.
    const rhythm = match(lag) + 0.5 * near(lag * 2) + near(lag * 4);
    // Every rhythm also fits at half and double speed. People settle near 110, so lean that way.
    const pull = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    const score = rhythm * pull * lengthBonus(bpm, seconds);
    if (score > bestScore) {
      best = lag;
      bestScore = score;
    }
  }
  // Something has to come back within the file. Going once round the whole file always matches, and proves nothing.
  const again = Math.max(match(best), best * 2 < x.length - 1 ? near(best * 2) : 0);
  if (best === 0 || again < MIN_CONFIDENCE) return null;
  return (RATE * 60) / sharpen(match, best, x.length);
}

/**
 * 10 ms steps are coarse: at 120 BPM the next one is 122.4. Measuring across 2, 4, 8 and 16 beats
 * divides that error by as much, the way timing ten swings of a pendulum beats timing one.
 */
function sharpen(match: (lag: number) => number, lag: number, length: number): number {
  let period = top(match, lag);
  for (let beats = 2; beats <= 16 && period * beats < length / 2; beats *= 2) {
    const guess = Math.round(period * beats);
    let at = guess;
    for (const near of [guess - 1, guess + 1]) if (match(near) > match(at)) at = near;
    if (match(at) < MIN_CONFIDENCE) break;
    period = top(match, at) / beats;
  }
  return period;
}

/** Where a curve through the three points around `lag` peaks. */
function top(match: (lag: number) => number, lag: number): number {
  const [a, b, c] = [match(lag - 1), match(lag), match(lag + 1)];
  const bend = a - 2 * b + c;
  return bend < 0 ? lag + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / bend)) : lag;
}

/** Runs past the end and on from the start, as a loop does. Without that, one bar has nothing to compare itself with. */
function correlate(x: Float32Array, lag: number): number {
  let sum = 0;
  const n = x.length;
  const split = n - (lag % n);
  for (let i = 0; i < split; i++) sum += (x[i] as number) * (x[i + n - split] as number);
  for (let i = split; i < n; i++) sum += (x[i] as number) * (x[i - split] as number);
  return sum;
}

/** Loops are cut to whole bars, most often 1, 2, 4 or 8 of them. A tempo that explains the length is more likely. */
function lengthBonus(bpm: number, seconds: number): number {
  const beats = wholeBars(bpm, seconds);
  if (beats === null || Math.abs((60 * beats) / seconds / bpm - 1) >= 0.02) return 1;
  return Number.isInteger(Math.log2(beats)) ? 1.3 : 1.1;
}

/** A loop that lasts exactly 8 beats says its tempo more precisely than any listening can. */
function snapToLength(bpm: number, seconds: number): number {
  const beats = wholeBars(bpm, seconds);
  if (beats === null) return bpm;
  const exact = (60 * beats) / seconds;
  return Math.abs(exact / bpm - 1) <= SNAP ? exact : bpm;
}

/** The number of beats if it comes out as bars of four, up to 32 bars. */
function wholeBars(bpm: number, seconds: number): number | null {
  const beats = Math.round((bpm * seconds) / 60);
  return beats >= 4 && beats <= 128 && beats % 4 === 0 ? beats : null;
}
