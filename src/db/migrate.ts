import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db, postgresClient } from "./db";

export async function runMigrations() {
  await migrate(db, { migrationsFolder: "./src/db/migrations" });
}

if (import.meta.main) {
  await runMigrations();
  await postgresClient.end();
}
