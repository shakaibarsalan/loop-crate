import { env, exports } from "cloudflare:workers";
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { drumLoop, PATTERNS, sine, wav } from "../scripts/synth.ts";
import { withDb } from "../src/db/client.ts";
import { MAX_BYTES } from "../src/routes/samples.ts";
import { store } from "../src/store.ts";
import { api, inChunks, json, KEY, settled, startEmpty, upload } from "./helpers.ts";

const loop = wav([drumLoop({ bpm: 124, bars: 2, pattern: PATTERNS.house })]);
const tone = (hz: number) => wav([sine(hz, 0.05)]);

beforeEach(startEmpty);

describe("uploading", () => {
  it("stores the file, analyses it in the background and serves the result", async () => {
    const response = await upload("house 124.wav", loop);
    expect(response.status).toBe(201);
    const { sample, duplicate } = await json(response);
    expect(duplicate).toBe(false);
    expect(sample).toMatchObject({ name: "house 124.wav", status: "processing", size: loop.length, bpm: null });

    const ready = await settled(sample.id);
    expect(ready).toMatchObject({ status: "ready", error: null, bpm: 124, channels: 1, bits: 16, sampleRate: 44_100 });
    expect(ready.seconds).toBeCloseTo((8 * 60) / 124, 3);
    expect(atob(ready.peaks)).toHaveLength(800);
    expect(ready).not.toHaveProperty("sha256");
  });

  it("recognises a file it already has and keeps one copy", async () => {
    const first = await json(upload("a.wav", loop));
    const again = await upload("same thing, new name.wav", loop);
    expect(again.status).toBe(200);
    expect(await json(again)).toMatchObject({ duplicate: true, sample: { id: first.sample.id, name: "a.wav" } });
    expect((await env.AUDIO.list()).objects.map((o) => o.key)).toEqual([first.sample.id]);
  });

  it("keeps one copy when the same file arrives five times at once", async () => {
    const all = await Promise.all([1, 2, 3, 4, 5].map((n) => json(upload(`${n}.wav`, loop))));
    expect(new Set(all.map((r) => r.sample.id)).size).toBe(1);
    expect(all.filter((r) => !r.duplicate)).toHaveLength(1);
    expect((await env.AUDIO.list()).objects).toHaveLength(1);
  });

  it("refuses anything that isn't a WAV and leaves nothing behind", async () => {
    for (const bytes of [new TextEncoder().encode("ID3 not a wav at all, just some text"), new Uint8Array(5)]) {
      const response = await upload("song.mp3", bytes);
      expect(response.status).toBe(415);
      expect((await json(response)).error.code).toBe("unsupported_audio");
    }
    expect((await env.AUDIO.list()).objects).toHaveLength(0);
    expect((await json(api(""))).samples).toEqual([]);
  });

  it("saves nothing when the upload breaks off halfway", async () => {
    await expect(store(env.AUDIO, "half", inChunks(loop.slice(0, 50_000), 4096), loop.length)).rejects.toThrow();
    expect(await env.AUDIO.head("half")).toBeNull();
  });

  it("hashes and stores the same bytes whatever size they arrive in", async () => {
    const small = tone(330);
    const hashes = [];
    for (const size of [1, 5, 12, 13, 4096]) {
      hashes.push(await store(env.AUDIO, `in-${size}`, inChunks(small, size), small.length));
      const saved = await env.AUDIO.get(`in-${size}`);
      expect(new Uint8Array(await (saved as R2ObjectBody).arrayBuffer())).toEqual(small);
    }
    const digest = Buffer.from(await crypto.subtle.digest("SHA-256", small)).toString("hex");
    expect(new Set(hashes)).toEqual(new Set([digest]));
  });

  it("needs the key", async () => {
    for (const headers of [{}, { Authorization: "Bearer wrong" }, { Authorization: "test-key" }] as Record<string, string>[]) {
      const response = await upload("a.wav", loop, headers);
      expect([400, 401]).toContain(response.status);
      expect((await json(response)).error.code).toBe("unauthorized");
    }
    expect((await api(`/${crypto.randomUUID()}`, { method: "DELETE" })).status).toBe(401);
  });

  it("checks the name and the size before it reads anything", async () => {
    expect((await upload("  ", loop)).status).toBe(400);
    expect((await upload("x".repeat(201), loop)).status).toBe(400);
    expect((await upload("empty.wav", new Uint8Array(0))).status).toBe(400);
    const huge = await api("?name=huge.wav", { method: "POST", body: loop, headers: { ...KEY, "Content-Length": String(MAX_BYTES + 1) } });
    expect(huge.status).toBe(413);
  });
});

describe("listing", () => {
  it("pages through everything once, even when samples share a timestamp", async () => {
    await Promise.all([100, 200, 300, 400, 500].map((hz) => upload(`${hz}.wav`, tone(hz))));
    await withDb(env, (db) => db.execute(sql`update samples set created_at = '2026-12-01T10:00:00.123Z'`));

    const seen: string[] = [];
    let cursor: string | null = "";
    let pages = 0;
    do {
      const page = await json(api(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`));
      seen.push(...page.samples.map((s: { name: string }) => s.name));
      cursor = page.next;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect([...seen].sort()).toEqual(["100.wav", "200.wav", "300.wav", "400.wav", "500.wav"]);
  });

  it("filters by name and tempo", async () => {
    const house = await json(upload("House 100% live.wav", loop));
    const pad = await json(upload("pad_soft.wav", tone(220)));
    await Promise.all([settled(house.sample.id), settled(pad.sample.id)]);
    const names = async (query: string) => (await json(api(query))).samples.map((s: { name: string }) => s.name);

    expect(await names("?q=house")).toEqual(["House 100% live.wav"]);
    // % and _ are wildcards in SQL. Here they have to mean themselves.
    expect(await names("?q=%25")).toEqual(["House 100% live.wav"]);
    expect(await names("?q=_")).toEqual(["pad_soft.wav"]);
    expect(await names("?bpm_min=120&bpm_max=130")).toEqual(["House 100% live.wav"]);
    expect(await names("?bpm_min=130")).toEqual([]);
  });

  it.each(["?limit=0", "?limit=101", "?limit=abc", "?bpm_min=fast", "?cursor=nonsense", "?cursor=fHw"])("explains what is wrong with %s", async (query) => {
    const response = await api(query);
    expect(response.status).toBe(400);
    expect((await json(response)).error.code).toBe("bad_query");
  });
});

describe("playing", () => {
  async function stored() {
    const { sample } = await json(upload("loop.wav", loop));
    return sample.audio.replace("/api/samples", "") as string;
  }

  it("sends the whole file, or exactly the part a player asks for", async () => {
    const path = await stored();
    const whole = await api(path);
    expect(whole.status).toBe(200);
    expect(whole.headers.get("Accept-Ranges")).toBe("bytes");
    expect(new Uint8Array(await whole.arrayBuffer())).toEqual(loop);

    const part = await api(path, { headers: { Range: "bytes=1000-1999" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("Content-Range")).toBe(`bytes 1000-1999/${loop.length}`);
    expect(part.headers.get("Content-Length")).toBe("1000");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(loop.slice(1000, 2000));

    const tail = await api(path, { headers: { Range: "bytes=-10" } });
    expect(new Uint8Array(await tail.arrayBuffer())).toEqual(loop.slice(-10));

    const outside = await api(path, { headers: { Range: `bytes=${loop.length}-` } });
    expect(outside.status).toBe(416);
    expect(outside.headers.get("Content-Range")).toBe(`bytes */${loop.length}`);
  });

  it("lets a browser reuse what it already has", async () => {
    const path = await stored();
    const first = await api(path);
    const etag = first.headers.get("ETag") as string;
    await first.arrayBuffer();
    for (const tag of [etag, `"other", ${etag}`, `W/${etag}`, "*"]) {
      expect((await api(path, { headers: { "If-None-Match": tag } })).status).toBe(304);
    }
    const Range = "bytes=0-9";
    const same = await api(path, { headers: { Range, "If-Range": etag } });
    const other = await api(path, { headers: { Range, "If-Range": '"older"' } });
    expect([same.status, other.status]).toEqual([206, 200]);
    await Promise.all([same.arrayBuffer(), other.arrayBuffer()]);
  });
});

describe("deleting", () => {
  it("removes the row and the audio, and the same file can come back", async () => {
    const { sample } = await json(upload("a.wav", loop));
    expect((await api(`/${sample.id}`, { method: "DELETE", headers: KEY })).status).toBe(204);
    expect((await api(`/${sample.id}`)).status).toBe(404);
    expect((await api(`/${sample.id}/audio`)).status).toBe(404);
    expect((await api(`/${sample.id}`, { method: "DELETE", headers: KEY })).status).toBe(404);
    expect((await upload("a.wav", loop)).status).toBe(201);
  });
});

it("answers unknown addresses and malformed ids with a plain 404", async () => {
  for (const path of ["/nope", "/nope/audio", "/../../secret", `/${crypto.randomUUID()}`]) expect((await api(path)).status).toBe(404);
  const elsewhere = await exports.default.fetch(new Request("https://crate.test/api/other"));
  expect(elsewhere.status).toBe(404);
  expect((await json(elsewhere)).error.code).toBe("not_found");
});
