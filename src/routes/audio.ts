import { Hono } from "hono";
import { isId, noSuchSample } from "../problem.ts";
import { parseRange } from "../range.ts";

export const audio = new Hono<{ Bindings: Env }>();

/**
 * Sends the audio, or the part of it a player asks for.
 *
 * Range support is what lets someone click in the middle of a 90 MB recording and hear that spot at
 * once. Safari won't play audio at all without it. This route never touches the database.
 */
audio.get("/:id/audio", async (c) => {
  const id = c.req.param("id");
  const file = isId(id) ? await c.env.AUDIO.head(id) : null;
  if (!file) return noSuchSample(c);

  const headers = new Headers({
    "Accept-Ranges": "bytes",
    // Audio never changes under its id. "private" keeps deleted samples out of shared caches.
    "Cache-Control": "private, max-age=3600, immutable",
    "Content-Type": "audio/wav",
    ETag: file.httpEtag,
  });

  if (matches(c.req.header("If-None-Match"), file.httpEtag)) return new Response(null, { status: 304, headers });

  // "If-Range" means: only a part if the file is still the one I have, otherwise all of it.
  const ifRange = c.req.header("If-Range");
  const range = ifRange && ifRange !== file.httpEtag ? null : parseRange(c.req.header("Range"), file.size);
  if (range === "outside") {
    return c.body(null, 416, { "Content-Range": `bytes */${file.size}`, "Accept-Ranges": "bytes" });
  }

  const object = await c.env.AUDIO.get(id, range ? { range } : undefined);
  if (!object) return noSuchSample(c); // deleted a moment ago

  headers.set("Content-Length", String(range?.length ?? file.size));
  if (range) headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${file.size}`);
  return new Response(object.body, { status: range ? 206 : 200, headers });
});

function matches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.trim() === "*" || header.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag);
}
