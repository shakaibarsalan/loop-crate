import { reset } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { withDb } from "../src/db/client.ts";

export const KEY = { Authorization: "Bearer test-key" };

export const api = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`https://crate.test/api/samples${path}`, init));

export const upload = (name: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = KEY) =>
  api(`?name=${encodeURIComponent(name)}`, { method: "POST", body, headers });

export const json = async (response: Response | Promise<Response>): Promise<any> => (await response).json();

/** Every test starts with an empty bucket and an empty table. */
export async function startEmpty() {
  await reset();
  await withDb(env, (db) => db.execute(sql`truncate samples`));
}

/** Asks until the queue has dealt with the sample. */
export async function settled(id: string) {
  for (let i = 0; i < 100; i++) {
    const { sample } = await json(api(`/${id}`));
    if (sample.status !== "processing") return sample;
    await scheduler.wait(50);
  }
  throw new Error(`Sample ${id} is still processing after 5 seconds.`);
}

/** Splits bytes into chunks, the way a network would. */
export function inChunks(bytes: Uint8Array, size: number): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, (at += size)));
    },
  });
}
