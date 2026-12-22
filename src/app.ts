import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { problem } from "./problem.ts";
import { audio } from "./routes/audio.ts";
import { samples } from "./routes/samples.ts";

export const app = new Hono<{ Bindings: Env }>();

app.use(secureHeaders());
app.route("/api/samples", samples);
app.route("/api/samples", audio);

app.notFound((c) => problem(c, 404, "not_found", "There is nothing at this address."));
app.onError((error, c) => {
  if (error instanceof HTTPException) return error.getResponse(); // a missing or wrong key
  console.error(JSON.stringify({ event: "request_failed", path: c.req.path, error: error.stack ?? String(error) }));
  return problem(c, 500, "internal", "Something went wrong on our side. Please try again.");
});
