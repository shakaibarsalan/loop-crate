import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { analyse } from "./audio/analyse.ts";
import { UnsupportedAudio } from "./audio/wav.ts";
import { type Db, withDb } from "./db/client.ts";
import { samples } from "./db/schema.ts";

export interface Job {
  id: string;
}

/** Messages that failed every retry end up in this queue. The name is set in cloudflare.config.ts. */
export const GAVE_UP = "loop-crate-gave-up";

/** Longer than all retries together take, so a sample that is still being retried isn't queued twice. */
const STUCK_AFTER_MS = 20 * 60_000;

/** If the database can't be reached this throws, and the queue delivers the whole batch again later. */
export async function consume(batch: MessageBatch<Job>, env: Env): Promise<void> {
  await withDb(env, async (db) => {
    for (const message of batch.messages) {
      const { id } = message.body;
      try {
        if (batch.queue === GAVE_UP) await fail(db, id, "Something went wrong while reading this file. Please upload it again.");
        else await analyseSample(env, db, id);
        message.ack();
      } catch (error) {
        console.error(JSON.stringify({ event: "analysis_failed", id, attempt: message.attempts, error: String(error) }));
        message.retry({ delaySeconds: 10 * 2 ** message.attempts });
      }
    }
  });
}

async function analyseSample(env: Env, db: Db, id: string): Promise<void> {
  // A queue may deliver the same message twice, and a sample may be deleted while it waits.
  // Both leave nothing to do here.
  const waiting = await db.query.samples.findFirst({ columns: { id: true }, where: stillWaiting(id) });
  if (!waiting) return;

  const audio = await env.AUDIO.get(id);
  if (!audio) return fail(db, id, "The audio of this sample is missing.");

  try {
    const result = await analyse(audio.body);
    const peaks = new Uint8Array(result.peaks.buffer);
    await db.update(samples).set({ ...result, peaks, status: "ready", error: null }).where(stillWaiting(id));
  } catch (error) {
    // Trying a damaged file again gives the same answer. Anything else may be a passing fault.
    if (error instanceof UnsupportedAudio) return fail(db, id, error.message);
    throw error;
  }
}

async function fail(db: Db, id: string, reason: string): Promise<void> {
  await db.update(samples).set({ status: "failed", error: reason }).where(stillWaiting(id));
}

const stillWaiting = (id: string) => and(eq(samples.id, id), eq(samples.status, "processing"));

/**
 * An upload saves the row first and queues the job second. If the Worker dies in between, the sample
 * would say "processing" for ever. This runs every ten minutes and queues those again.
 */
export async function requeueStuck(env: Env, now = Date.now()): Promise<number> {
  return withDb(env, async (db) => {
    const stuck = await db
      .select({ id: samples.id })
      .from(samples)
      .where(and(eq(samples.status, "processing"), lt(samples.queuedAt, new Date(now - STUCK_AFTER_MS))))
      .orderBy(asc(samples.queuedAt))
      .limit(100); // the most a single sendBatch takes
    if (stuck.length === 0) return 0;
    await env.JOBS.sendBatch(stuck.map(({ id }) => ({ body: { id } })));
    await db.update(samples).set({ queuedAt: new Date(now) }).where(inArray(samples.id, stuck.map((s) => s.id)));
    return stuck.length;
  });
}
