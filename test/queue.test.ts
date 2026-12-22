import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { drumLoop, PATTERNS, wav } from "../scripts/synth.ts";
import { withDb } from "../src/db/client.ts";
import { samples } from "../src/db/schema.ts";
import { consume, GAVE_UP, type Job, requeueStuck } from "../src/queue.ts";
import { startEmpty } from "./helpers.ts";

const loop = wav([drumLoop({ bpm: 100, bars: 2, pattern: PATTERNS.rock })]);

beforeEach(startEmpty);

/** A sample that was saved but never put on the queue. */
async function waiting(audio: Uint8Array | null, queuedAt = new Date()): Promise<string> {
  const id = crypto.randomUUID();
  if (audio) await env.AUDIO.put(id, audio);
  await withDb(env, (db) => db.insert(samples).values({ id, name: "x.wav", size: 1, sha256: id, queuedAt }));
  return id;
}

const row = (id: string) => withDb(env, (db) => db.query.samples.findFirst({ where: eq(samples.id, id) }));

async function deliver(ids: string[], { queue = "loop-crate-analyse", bindings = env as Env, attempts = 1 } = {}) {
  const batch = createMessageBatch<Job>(queue, ids.map((id) => ({ id: `message-${id}`, timestamp: new Date(), attempts, body: { id } })));
  const delays: (number | undefined)[] = [];
  for (const message of batch.messages) {
    const retry = message.retry.bind(message);
    message.retry = (options) => {
      delays.push(options?.delaySeconds);
      retry(options);
    };
  }
  await consume(batch, bindings);
  return { ...(await getQueueResult(batch, createExecutionContext())), delays };
}

describe("analysing", () => {
  it("does nothing the second time a message arrives", async () => {
    const id = await waiting(loop);
    await deliver([id]);
    expect(await row(id)).toMatchObject({ status: "ready", bpm: 100 });
    await env.AUDIO.delete(id); // would turn it into a failure if it were read again
    const again = await deliver([id]);
    expect(again.explicitAcks).toHaveLength(1);
    expect(await row(id)).toMatchObject({ status: "ready", bpm: 100 });
  });

  it("explains a damaged file, and doesn't try it again", async () => {
    const id = await waiting(loop.slice(0, 30));
    const result = await deliver([id]);
    expect(result.delays).toEqual([]);
    expect(await row(id)).toMatchObject({ status: "failed", error: "The WAV file has no format section." });
  });

  it("one bad file doesn't hold up the others in its batch", async () => {
    const ids = [await waiting(new Uint8Array(100)), await waiting(null), await waiting(loop), crypto.randomUUID()];
    const result = await deliver(ids);
    expect(result.explicitAcks).toHaveLength(4);
    expect(await Promise.all(ids.map(async (id) => (await row(id))?.status))).toEqual(["failed", "failed", "ready", undefined]);
  });

  it("tries again later when storage has a bad moment, waiting longer each time", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const id = await waiting(loop);
    const broken = { ...env, AUDIO: { get: () => Promise.reject(new Error("R2 is having a moment")) } } as unknown as Env;
    for (const attempts of [1, 2, 3]) {
      const result = await deliver([id], { bindings: broken, attempts });
      expect(result.explicitAcks).toEqual([]);
      expect(result.retryMessages).toHaveLength(1);
      expect(result.delays).toEqual([10 * 2 ** attempts]);
    }
    expect((await row(id))?.status).toBe("processing");
    expect(log).toHaveBeenCalledTimes(3);
    log.mockRestore();
  });

  it("tells the uploader when every retry failed", async () => {
    const id = await waiting(loop);
    await deliver([id], { queue: GAVE_UP });
    expect(await row(id)).toMatchObject({ status: "failed", error: expect.stringContaining("upload it again") });
  });
});

describe("the scheduled check", () => {
  it("queues samples that got stuck and leaves recent ones alone", async () => {
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
    const stuck = await waiting(loop, minutesAgo(30));
    const recent = await waiting(loop, minutesAgo(5));
    expect(await requeueStuck(env)).toBe(1);
    await vi.waitFor(async () => expect((await row(stuck))?.status).toBe("ready"), { timeout: 5000, interval: 50 });
    expect((await row(recent))?.status).toBe("processing");
    expect(await requeueStuck(env)).toBe(0);
  });
});
