import { describe, expect, it } from "vitest";
import { drumLoop, PATTERNS, sine, wav } from "../scripts/synth.ts";
import { analyse, COLUMNS } from "../src/audio/analyse.ts";
import { PeakBuilder } from "../src/audio/peaks.ts";
import { UnsupportedAudio } from "../src/audio/wav.ts";
import { inChunks } from "./helpers.ts";

const read = (bytes: Uint8Array, chunk = 65_536) => analyse(inChunks(bytes, chunk));

describe("reading WAV files", () => {
  const tone = sine(441, 0.5, 0.5);

  it.each([
    ["8 bit", { bits: 8 }],
    ["16 bit", { bits: 16 }],
    ["24 bit", { bits: 24 }],
    ["32 bit", { bits: 32 }],
    ["32 bit float", { float: true }],
    ["24 bit with the extensible header", { bits: 24, extensible: true }],
    ["float with the extensible header", { float: true, extensible: true }],
  ] as const)("%s", async (_, options) => {
    const a = await read(wav([tone, tone], options));
    expect(a).toMatchObject({ seconds: 0.5, sampleRate: 44_100, channels: 2 });
    // A sine at half volume peaks at -6 dB, and its average level is 3 dB lower.
    expect(a.peakDb).toBeCloseTo(-6, 0);
    expect(a.rmsDb).toBeCloseTo(-9, 0);
  });

  it("gives the same result however the bytes are cut up", async () => {
    const file = wav([tone.subarray(0, 3000), tone.subarray(100, 3100), tone.subarray(200, 3200)], {
      bits: 24,
      before: [{ id: "LIST", bytes: new Uint8Array(27) }],
      after: [{ id: "id3 ", bytes: new Uint8Array(400).fill(255) }],
    });
    const whole = await read(file, file.length);
    for (const size of [1, 2, 7, 11, 1000]) expect(await read(file, size)).toEqual(whole);
    expect(whole.channels).toBe(3);
    expect(whole.seconds).toBeCloseTo(3000 / 44_100, 6);
  });

  it.each([0, 0xffffffff])("reads to the end when the recorder never wrote the length (%i)", async (claimedSize) => {
    expect((await read(wav([tone], { claimedSize }))).seconds).toBe(0.5);
  });

  it("uses what is there when the file was cut off", async () => {
    const file = wav([tone]);
    expect((await read(file.subarray(0, 44 + 22_051))).seconds).toBeCloseTo(0.25, 3);
  });

  it("isn't thrown off by broken samples in a float file", async () => {
    const broken = tone.slice();
    broken[100] = Number.NaN;
    broken[200] = Number.POSITIVE_INFINITY;
    expect((await read(wav([broken], { float: true }))).peakDb).toBeCloseTo(-6, 0);
  });

  it.each([
    ["an MP3", new TextEncoder().encode("ID3\u0004 this is an mp3 and not a wav")],
    ["an empty file", new Uint8Array(0)],
    ["a WAV without audio", wav([new Float32Array(0)])],
    ["a header and nothing else", wav([tone]).subarray(0, 20)],
    ["compressed audio in a WAV", changed(wav([tone]), 20, 85)],
    ["zero channels", changed(wav([tone]), 22, 0)],
    ["a sample rate of 1", changed(changed(wav([tone]), 24, 1), 25, 0)],
  ])("refuses %s", async (_, bytes) => {
    await expect(read(bytes)).rejects.toThrow(UnsupportedAudio);
  });
});

describe("drawing the waveform", () => {
  it("keeps a single loud sample visible in a long file", () => {
    const peaks = new PeakBuilder(COLUMNS);
    const block = new Float32Array(44_100);
    for (let s = 0; s < 60; s++) {
      block[5] = s === 30 ? 1 : 0;
      peaks.push(block);
    }
    const drawn = peaks.finish();
    expect(drawn).toHaveLength(COLUMNS * 2);
    const loud = [...drawn.keys()].filter((i) => drawn[i] === 127);
    expect(loud.length).toBeGreaterThanOrEqual(1);
    for (const i of loud) expect(i / 2 / COLUMNS).toBeCloseTo(0.5, 1);
  });

  it("fills every column even when there are fewer samples than columns", () => {
    const peaks = new PeakBuilder(10);
    peaks.push(new Float32Array([0.5, -0.5, 1]));
    expect([...peaks.finish()].filter((v) => v !== 0).length).toBe(20);
  });
});

describe("finding the tempo", () => {
  const patterns = Object.entries(PATTERNS);
  const cases = patterns.flatMap(([name, pattern]) => [90, 100, 110, 120, 128].map((bpm) => ({ name, pattern, bpm })));

  it.each(cases)("$name at $bpm BPM", async ({ pattern, bpm }) => {
    const { bpm: found } = await read(wav([drumLoop({ bpm, bars: 4, pattern })]));
    expect(found).toBeCloseTo(bpm, 1);
  });

  it("is exact for four loops in five, and never worse than half or double", async () => {
    const all = {
      ...PATTERNS,
      kicks: { kick: "x...x...x...x..." },
      dembow: { kick: "x...x...x...x...", snare: "...x..x....x..x." },
      trap: { kick: "x.....x...x.....", snare: "........x.......", hat: "x.x.x.xxx.x.xxxx" },
    };
    const count = { exact: 0, half: 0, double: 0, wrong: 0 };
    for (const pattern of Object.values(all)) {
      for (const bpm of [72, 80, 86, 90, 97, 100, 110, 120, 124, 128, 140, 150, 174]) {
        for (const bars of [2, 4, 8]) {
          const found = (await read(wav([drumLoop({ bpm, bars, pattern, sampleRate: 22_050 })], { sampleRate: 22_050 }))).bpm;
          count[found === bpm ? "exact" : found === bpm / 2 ? "half" : found === bpm * 2 ? "double" : "wrong"]++;
        }
      }
    }
    expect(count.wrong).toBe(0);
    expect(count.exact).toBeGreaterThanOrEqual(0.8 * 273);
  }, 60_000);

  it("stays within half a BPM when the loop is followed by silence", async () => {
    const loop = drumLoop({ bpm: 97, bars: 8, pattern: PATTERNS.rock });
    const padded = new Float32Array(loop.length + 20_000);
    padded.set(loop);
    expect((await read(wav([padded]))).bpm).toBeCloseTo(97, 0);
  });

  const beatless: [name: string, sound: Float32Array][] = [
    ["a held note", sine(220, 6)],
    ["silence", new Float32Array(44_100 * 3)],
    ["a very short sound", sine(220, 0.2)],
  ];
  for (const seconds of [0.5, 1, 2, 4]) {
    beatless.push([`a single hit in ${seconds} s`, drumLoop({ bpm: 240 / seconds, bars: 1, pattern: { kick: "x..............." } })]);
  }

  it.each(beatless)("says nothing about %s", async (_, sound) => {
    expect((await read(wav([sound]))).bpm).toBeNull();
  });
});

function changed(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const copy = bytes.slice();
  copy[at] = value;
  if (at === 24 || at === 25) copy[26] = copy[27] = 0;
  return copy;
}
