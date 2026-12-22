import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ErrorJson } from "./api-types.ts";

/** Every error from the API has this shape. `code` is for programs, `message` is for people. */
export function problem(c: Context, status: ContentfulStatusCode, code: string, message: string) {
  return c.json<ErrorJson>({ error: { code, message } }, status);
}

/** Checked before an id reaches the database, which would answer a malformed one with an error. */
export const isId = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

export const noSuchSample = (c: Context) => problem(c, 404, "not_found", "There is no such sample.");
