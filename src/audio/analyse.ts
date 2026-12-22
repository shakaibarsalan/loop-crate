import { PeakBuilder } from "./peaks.ts";
import { TempoFinder } from "./tempo.ts";
import { type WavFormat, WavReader } from "./wav.ts";

export const COLUMNS = 400;

export interface Analysis {
  seconds: number;
  sampleRate: number;
  channels: number;
  bits: number;
  /** Loudest sample and average level, in dB below full scale. Silence is -120. */
  peakDb: number;
  rmsDb: number;
  bpm: number | null;
  peaks: Int8Array;
}

/** Reads a WAV once, front to back, and measures everything on the way. */
export async function analyse(audio: ReadableStream<Uint8Array>): Promise<Analysis> {
  const peaks = new PeakBuilder(COLUMNS);
  let tempo: TempoFinder | undefined;
  let loudest = 0;
  let energy = 0;

  const wav = new WavReader((block, format) => {
    tempo ??= new TempoFinder(format.sampleRate);
    peaks.push(block.mono);
    tempo.push(block.mono);
    if (block.peak > loudest) loudest = block.peak;
    energy += block.energy;
  });

  const reader = audio.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      wav.push(value);
    }
  } catch (error) {
    // Stop the download as soon as the file turns out to be something else.
    await reader.cancel().catch(() => {});
    throw error;
  }
  wav.end();

  const format = wav.format as WavFormat;
  const seconds = wav.frames / format.sampleRate;
  return {
    seconds,
    sampleRate: format.sampleRate,
    channels: format.channels,
    bits: format.bits,
    peakDb: toDb(loudest),
    rmsDb: toDb(Math.sqrt(energy / (wav.frames * format.channels))),
    bpm: tempo?.finish(seconds) ?? null,
    peaks: peaks.finish(),
  };
}

function toDb(level: number): number {
  return level <= 1e-6 ? -120 : Math.round(200 * Math.log10(level)) / 10;
}
