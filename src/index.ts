import { app } from "./app.ts";
import { consume, type Job, requeueStuck } from "./queue.ts";

export default {
  fetch: app.fetch,
  queue: consume,
  async scheduled(_controller, env) {
    await requeueStuck(env);
  },
} satisfies ExportedHandler<Env, Job>;
