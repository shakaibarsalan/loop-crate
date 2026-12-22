import { and, desc, eq, gte, ilike, lte, type SQL, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { ListJson, SampleJson, UploadJson } from "../api-types.ts";
import { UnsupportedAudio } from "../audio/wav.ts";
import { withDb } from "../db/client.ts";
import { type Sample, samples as table } from "../db/schema.ts";
import { isId, noSuchSample, problem } from "../problem.ts";
import { store } from "../store.ts";

type App = { Bindings: Env };

/** Cloudflare accepts request bodies up to 100 MB on the smaller plans. */
export const MAX_BYTES = 95 * 1024 * 1024;

export const samples = new Hono<App>();

/** Without a key in the settings nobody can upload. A forgotten secret must not open the bucket to everyone. */
const owner = createMiddleware<App>(async (c, next) => {
  const token = c.env.UPLOAD_KEY;
  if (!token) return problem(c, 503, "uploads_off", "Uploads are switched off: UPLOAD_KEY is not set.");
  const refused = { error: { code: "unauthorized", message: "This needs the upload key." } };
  return bearerAuth<App>({
    token,
    noAuthenticationHeader: { message: refused },
    invalidAuthenticationHeader: { message: refused },
    invalidToken: { message: refused },
  })(c, next);
});

/** The file is the request body itself. A multipart form would have to be read into memory first. */
samples.post("/", owner, async (c) => {
  const name = z.string().trim().min(1).max(200).safeParse(c.req.query("name"));
  if (!name.success) return problem(c, 400, "bad_name", "Add ?name= with a file name of up to 200 characters.");
  const size = Number(c.req.header("Content-Length"));
  const body = c.req.raw.body;
  if (!Number.isSafeInteger(size)) return problem(c, 411, "length_required", "The Content-Length header is missing.");
  if (size > MAX_BYTES) return problem(c, 413, "too_large", `Files can be up to ${MAX_BYTES / 1024 / 1024} MB.`);
  if (!body || size === 0) return problem(c, 400, "empty", "The file is empty.");

  const id = crypto.randomUUID();
  let sha256: string;
  try {
    sha256 = await store(c.env.AUDIO, id, body, size);
  } catch (error) {
    if (error instanceof UnsupportedAudio) return problem(c, 415, "unsupported_audio", error.message);
    throw error;
  }

  try {
    return await withDb(c.env, async (db) => {
      const [added] = await db.insert(table).values({ id, name: name.data, size, sha256 }).onConflictDoNothing({ target: table.sha256 }).returning();
      if (!added) {
        await c.env.AUDIO.delete(id);
        const existing = await db.query.samples.findFirst({ where: eq(table.sha256, sha256) });
        // It can only be gone if someone deleted it this very moment.
        if (!existing) return problem(c, 409, "try_again", "This file was just deleted. Please upload it again.");
        return c.json<UploadJson>({ sample: present(existing), duplicate: true });
      }
      // If this fails the row is safe, and the scheduled check queues it again.
      await c.env.JOBS.send({ id }).catch((error) => console.error(JSON.stringify({ event: "queue_failed", id, error: String(error) })));
      return c.json<UploadJson>({ sample: present(added), duplicate: false }, 201);
    });
  } catch (error) {
    await c.env.AUDIO.delete(id).catch(() => {});
    throw error;
  }
});

const number = z.coerce.number().finite();
const listQuery = z.object({
  q: z.string().trim().max(200).optional(),
  bpm_min: number.optional(),
  bpm_max: number.optional(),
  limit: number.int().min(1).max(100).default(30),
  cursor: z.string().transform(decodeCursor).optional(),
});

samples.get("/", async (c) => {
  const query = listQuery.safeParse(c.req.query());
  if (!query.success) {
    const issue = query.error.issues[0];
    return problem(c, 400, "bad_query", `${issue?.path.join(".")}: ${issue?.message}`);
  }
  const { q, bpm_min, bpm_max, limit, cursor } = query.data;
  const where: (SQL | undefined)[] = [
    q ? ilike(table.name, `%${q.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
    bpm_min === undefined ? undefined : gte(table.bpm, bpm_min),
    bpm_max === undefined ? undefined : lte(table.bpm, bpm_max),
    // Compared as a pair: samples uploaded in the same millisecond are told apart by id.
    cursor && sql`(${table.createdAt}, ${table.id}) < (${cursor.at}::timestamptz, ${cursor.id}::uuid)`,
  ];
  // One more than asked for shows whether there is a next page, without counting the table.
  const rows = await withDb(c.env, (db) =>
    db.select().from(table).where(and(...where)).orderBy(desc(table.createdAt), desc(table.id)).limit(limit + 1),
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return c.json<ListJson>({ samples: page.map(present), next: rows.length > limit && last ? encodeCursor(last) : null });
});

samples.get("/:id", async (c) => {
  const id = c.req.param("id");
  if (!isId(id)) return noSuchSample(c);
  const row = await withDb(c.env, (db) => db.query.samples.findFirst({ where: eq(table.id, id) }));
  return row ? c.json({ sample: present(row) }) : noSuchSample(c);
});

samples.delete("/:id", owner, async (c) => {
  const id = c.req.param("id");
  if (!isId(id)) return noSuchSample(c);
  const gone = await withDb(c.env, (db) => db.delete(table).where(eq(table.id, id)).returning({ id: table.id }));
  // Row first: audio without a row is invisible, a row without audio is a broken entry in the list.
  await c.env.AUDIO.delete(id);
  return gone.length > 0 ? c.body(null, 204) : noSuchSample(c);
});

/** What the outside sees of a row. */
function present({ peaks, sha256: _, queuedAt: __, createdAt, ...row }: Sample): SampleJson {
  return {
    ...row,
    createdAt: createdAt.toISOString(),
    audio: `/api/samples/${row.id}/audio`,
    peaks: peaks && Buffer.from(peaks).toString("base64"),
  };
}

function encodeCursor(row: Sample): string {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString("base64url");
}

function decodeCursor(text: string, ctx: z.RefinementCtx): { at: string; id: string } {
  const [at, id] = Buffer.from(text, "base64url").toString().split("|");
  if (z.iso.datetime().safeParse(at).success && z.guid().safeParse(id).success) return { at: at as string, id: id as string };
  ctx.addIssue({ code: "custom", message: "is not a cursor from a previous page" });
  return z.NEVER;
}
