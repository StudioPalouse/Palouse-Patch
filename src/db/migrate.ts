import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath, pathToFileURL } from "node:url";
import { db, sql } from "./client.ts";

export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

export async function runMigrations() {
  await migrate(db, { migrationsFolder });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runMigrations();
  console.log("Migrations complete");
  await sql.end();
}
