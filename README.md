# Loop Crate

A library for loops and one-shots. Drop in WAV files, and each one gets its waveform, tempo, length in bars and loudness. Loops play back without a gap, and a long recording starts from wherever you click.

It runs on Cloudflare Workers: a Hono API, R2 for the audio, a queue for the analysis, Postgres through Hyperdrive with Drizzle, and a React app in front. TypeScript everywhere.

![The library with eight samples, one of them playing](docs/loop-crate.jpg)

## Run it

You need Node 24 and Docker. No Cloudflare account: R2, the queue and the Worker itself run on your machine.

```bash
git clone https://github.com/shakaibarsalan/loop-crate
cd loop-crate
npm install
cp .dev.vars.example .dev.vars
npm run db:up        # Postgres in Docker, port 5439
npm run db:migrate
npm run dev          # http://localhost:8787
```

In a second terminal, `npm run demo` adds eight generated loops, so there is something to play. Uploading your own files asks for a key once; on your machine it is `local-key`.

## How a file travels

```mermaid
flowchart LR
  B[Browser] -- upload --> W[Worker]
  W -- streams the file --> R[(R2)]
  W -- saves a row --> P[(Postgres)]
  W -- id --> Q[[Queue]]
  Q --> C[Consumer]
  R -- streams it back --> C
  C -- waveform, tempo, loudness --> P
  B -- range requests --> W
```

The upload answers as soon as the file is stored. The analysis happens in a queue consumer a moment later, and the page picks up the result.

## Decisions

**Nothing holds a whole file.** A Worker has 128 MB of memory and an upload can be 95 MB. The upload is passed on to R2 chunk by chunk while its SHA-256 is computed. The analysis reads the file once, front to back, and keeps under 100 KB of it at any time. The largest file, six minutes of 24-bit stereo, takes about a third of a second of CPU on an M1 Pro.

**Drawing a waveform without knowing the length.** WAV headers can't be trusted: a recorder that lost power leaves the length empty. So the waveform starts with one sample per column, and whenever the columns run out, neighbours are merged and each covers twice as much. One loud click in an hour of silence still shows.

**Finding the tempo.** The analyser follows how loud the sound is every 10 ms, keeps the rises, and looks for the distance at which they line up again. The same test has to hold for half a bar and a whole bar, which is what separates the beat from a syncopated kick. If the file is a whole number of bars long, that length settles the last decimal. Over 273 generated drum loops (seven patterns, 72 to 174 BPM, 2 to 8 bars) it finds the exact tempo for 221 and its half or double for the other 52. A held note or a single hit gets no tempo at all.

**Two ways to play.** An `<audio>` element leaves a short silence every time it starts over, which ruins a drum loop. Web Audio joins the end to the start on the exact sample, but it has to download the whole file first. Samples up to 30 seconds go through Web Audio. Longer ones stream with range requests, so a click in the middle of a 90 MB recording plays from there right away.

**Everything can happen twice.** Queues may deliver a message more than once, so the consumer only touches rows that are still waiting. Two uploads of the same file at the same moment end up as one sample, because the hash is unique in the database. A damaged file fails once with a reason the uploader can read. A storage error is tried again after 20, 40, 80 and 160 seconds, and then the sample says that it failed. If a Worker dies between saving the row and queueing the job, a check every ten minutes finds the row and queues it again.

**Paging by position.** The list continues after the last sample you saw, not after a number of rows, so nothing is skipped or shown twice when someone uploads while you scroll. The index is plain on purpose: Drizzle's `.desc()` adds `NULLS LAST`, and Postgres then can't use it for `ORDER BY created_at DESC`.

## API

| | |
|---|---|
| `POST /api/samples?name=kick.wav` | Upload. The body is the file. Needs `Authorization: Bearer <key>`. |
| `GET /api/samples` | Newest first. Takes `q`, `bpm_min`, `bpm_max`, `limit` and `cursor`. |
| `GET /api/samples/:id` | One sample. |
| `GET /api/samples/:id/audio` | The audio. Understands `Range`, `If-Range` and `If-None-Match`. |
| `DELETE /api/samples/:id` | Removes it. Needs the key. |

Errors look the same everywhere: `{ "error": { "code": "too_large", "message": "Files can be up to 95 MB." } }`

WAV files can have 8, 16, 24 or 32 bits, or 32-bit float, any sample rate from 4 kHz up and any number of channels up to 32.

## Tests

```bash
npm test
```

93 tests run inside the Workers runtime against a real Postgres and local R2 and queues, so they cover the same code paths as production: five simultaneous uploads of one file, an upload that breaks off halfway, a file cut into one-byte chunks, storage that fails and comes back.

## Deploy

Create an R2 bucket `loop-crate-audio`, the queues `loop-crate-analyse` and `loop-crate-gave-up`, and a Hyperdrive configuration for your Postgres. Put the Hyperdrive id in `cloudflare.config.ts`, run `DATABASE_URL=... npm run db:migrate`, set the secret `UPLOAD_KEY`, then `npm run deploy`. Without the secret, uploads stay switched off.

## Licence

MIT
