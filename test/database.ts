import { Client } from "pg";
import { migrateDatabase } from "../scripts/migrate.ts";

/** Runs once in Node before the tests: makes an empty database with the real migrations in it. */
export default async function setup(): Promise<void> {
  const url = process.env.TEST_DATABASE_URL ?? "postgres://loop:loop@127.0.0.1:5439/loop_crate_test";
  const admin = new URL(url);
  const name = admin.pathname.slice(1);
  if (!name.endsWith("_test")) throw new Error(`Refusing to wipe "${name}": the test database has to end in _test.`);
  admin.pathname = "/postgres";
  const client = new Client({ connectionString: admin.href });
  await client.connect().catch((error) => {
    throw new Error("Postgres isn't running. Start it with: npm run db:up", { cause: error });
  });
  await client.query(`drop database if exists "${name}" with (force)`);
  await client.query(`create database "${name}"`);
  await client.end();
  await migrateDatabase(url);
}
