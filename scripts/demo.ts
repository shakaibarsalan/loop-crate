import { mkdir, readFile, writeFile } from "node:fs/promises";
import { drumLoop, PATTERNS, sine, wav } from "./synth.ts";

/** Fills a running library with generated loops: `npm run demo`, while `npm run dev` is running. */
const address = process.env.CRATE_URL ?? "http://localhost:8787";
const key = process.env.UPLOAD_KEY ?? /^UPLOAD_KEY=(.+)$/m.exec(await readFile(".dev.vars", "utf8").catch(() => ""))?.[1];
if (!key) throw new Error("No upload key. Copy .dev.vars.example to .dev.vars first.");

const { house, boomBap, rock, drumAndBass } = PATTERNS;
const loops: [name: string, sound: Float32Array][] = [
  ["Warehouse", drumLoop({ bpm: 124, bars: 4, pattern: house, bass: 55 })],
  ["Back Room", drumLoop({ bpm: 90, bars: 2, pattern: boomBap, bass: 49 })],
  ["Garage Band", drumLoop({ bpm: 110, bars: 4, pattern: rock })],
  ["Night Bus", drumLoop({ bpm: 172, bars: 4, pattern: drumAndBass, bass: 43.7 })],
  ["Four To The Floor", drumLoop({ bpm: 128, bars: 8, pattern: { kick: house.kick } })],
  ["Hats Only", drumLoop({ bpm: 100, bars: 2, pattern: { hat: "x.xxx.x.x.xxx.xx" } })],
  ["Kick", drumLoop({ bpm: 240, bars: 1, pattern: { kick: "x..............." } })],
  ["Test Tone A440", sine(440, 2, 0.5)],
];

await mkdir("demo", { recursive: true });
for (const [name, sound] of loops) {
  const file = wav([sound], { bits: 24 });
  await writeFile(`demo/${name}.wav`, file);
  const response = await fetch(`${address}/api/samples?name=${encodeURIComponent(`${name}.wav`)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: file,
  });
  const body = (await response.json()) as { duplicate?: boolean; error?: { message: string } };
  console.log(`${name}: ${body.error?.message ?? (body.duplicate ? "already there" : "added")}`);
}
