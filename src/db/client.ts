import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import * as schema from "./schema.ts";

export type Db = NodePgDatabase<typeof schema>;

/**
 * Opens a connection for one request or one queue batch.
 *
 * A Worker can't share a socket between requests, so there is no pool here. Hyperdrive holds the
 * pool next to the database, which makes this connect a short hop instead of a full handshake.
 */
export async function withDb<T>(env: Env, work: (db: Db) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DB.connectionString, connectionTimeoutMillis: 5000 });
  // Without a listener a connection that breaks while idle would crash the Worker.
  // Nothing is lost by staying quiet: the next query on it fails and says why.
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(drizzle(client, { schema }));
  } finally {
    await client.end().catch(() => {});
  }
}
