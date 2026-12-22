import { createHash } from "node:crypto";
import { UnsupportedAudio } from "./audio/wav.ts";

/**
 * Streams an upload into R2 and returns its SHA-256.
 *
 * The file passes through in small chunks and is never held whole, so uploads can be as large as
 * the platform allows. Something that isn't a WAV is refused before anything is written.
 */
export async function store(bucket: R2Bucket, key: string, body: ReadableStream<Uint8Array>, size: number): Promise<string> {
  const reader = body.getReader();
  const start = await readStart(reader, 12);
  if (!isWav(start)) {
    await reader.cancel().catch(() => {});
    throw new UnsupportedAudio("Only WAV files are supported.");
  }

  const hash = createHash("sha256");
  // R2 wants to know the length before it starts. This also fails the write if the upload ends early.
  const { readable, writable } = new FixedLengthStream(size);
  const copy = async () => {
    const writer = writable.getWriter();
    try {
      for (let chunk: Uint8Array | undefined = start; chunk; chunk = (await reader.read()).value) {
        hash.update(chunk);
        await writer.write(chunk);
      }
      await writer.close();
    } catch (error) {
      await writer.abort(error).catch(() => {});
      throw error;
    }
  };

  const done = await Promise.allSettled([copy(), bucket.put(key, readable, { httpMetadata: { contentType: "audio/wav" } })]);
  for (const part of done) if (part.status === "rejected") throw part.reason;
  return hash.digest("hex");
}

/** Reads until there are at least `length` bytes, or the upload ends. */
async function readStart(reader: ReadableStreamDefaultReader<Uint8Array>, length: number): Promise<Uint8Array> {
  let start = new Uint8Array(0);
  while (start.length < length) {
    const { done, value } = await reader.read();
    if (done) break;
    const joined = new Uint8Array(start.length + value.length);
    joined.set(start);
    joined.set(value, start.length);
    start = joined;
  }
  return start;
}

function isWav(start: Uint8Array): boolean {
  const text = String.fromCharCode(...start.subarray(0, 12));
  return text.length === 12 && text.startsWith("RIFF") && text.endsWith("WAVE");
}
