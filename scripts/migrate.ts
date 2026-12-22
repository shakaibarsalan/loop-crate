import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

export async function migrateDatabase(connectionString: string): Promise<void> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await migrate(drizzle(client), { migrationsFolder: new URL("../drizzle", import.meta.url).pathname });
  } finally {
    await client.end();
  }
}

if (import.meta.main) {
  await migrateDatabase(process.env.DATABASE_URL ?? "postgres://loop:loop@127.0.0.1:5439/loop_crate");
  console.log("The database is up to date.");
}
