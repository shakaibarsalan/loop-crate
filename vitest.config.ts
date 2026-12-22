import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const database = process.env.TEST_DATABASE_URL ?? "postgres://loop:loop@127.0.0.1:5439/loop_crate_test";

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      miniflare: {
        bindings: { UPLOAD_KEY: "test-key" },
        hyperdrives: { DB: database },
        queueConsumers: {
          "loop-crate-analyse": { maxBatchTimeout: 0.05 },
          "loop-crate-gave-up": { maxBatchTimeout: 0.05 },
        },
      },
    }),
  ],
  test: {
    globalSetup: ["./test/database.ts"],
    env: { TEST_DATABASE_URL: database },
    // The files share one database.
    fileParallelism: false,
  },
});
