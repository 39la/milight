import { defineConfig } from "drizzle-kit";

/**
 * Drizzle Kit only generates SQL for the instance that runs it. Migration
 * files are not tracked in this repository, so `migrations/` stays a local,
 * per-instance directory.
 *
 * `drizzle-kit migrate` and `drizzle-kit push` must not be used: the former
 * writes a second history outside D1's `d1_migrations`, and the latter applies
 * changes without review.
 */
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./migrations",
  // Keep generated SQL aligned with the snake_case columns in schema.ts.
  casing: "snake_case",
  strict: true,
  verbose: true,
});
