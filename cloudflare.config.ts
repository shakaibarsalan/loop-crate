import { bindings, defineConfig, triggers } from "cf/config";
import type { Job } from "./src/queue.ts";

export default defineConfig({
  worker: {
    name: "loop-crate",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    entrypoint: "src/index.ts",
    env: {
      AUDIO: bindings.r2({ name: "loop-crate-audio" }),
      JOBS: bindings.queue<Job>({ name: "loop-crate-analyse" }),
      DB: bindings.hyperdrive({
        // A placeholder. Creating the Hyperdrive configuration gives you the real one.
        id: "00000000000000000000000000000000",
        dev: { connectionString: "postgres://loop:loop@127.0.0.1:5439/loop_crate" },
      }),
      /** Uploading and deleting need it. Listening doesn't. */
      UPLOAD_KEY: bindings.secret(),
    },
    triggers: [
      triggers.queue({
        name: "loop-crate-analyse",
        maxBatchSize: 5,
        maxBatchTimeout: 1,
        maxRetries: 4,
        deadLetterQueue: "loop-crate-gave-up",
      }),
      // src/queue.ts tells the two apart by this name.
      triggers.queue({ name: "loop-crate-gave-up", maxBatchSize: 10, maxBatchTimeout: 5 }),
      triggers.scheduled({ schedule: "*/10 * * * *" }),
    ],
    assets: { notFoundHandling: "single-page-application", runWorkerFirst: ["/api/*"] },
    // The largest file needs a second or two. This leaves room and still stops a runaway.
    limits: { cpuMs: 60_000 },
    observability: { enabled: true },
  },
});
