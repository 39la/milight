import { applyD1Migrations, env } from "cloudflare:test";

declare global {
  namespace Cloudflare {
    interface Env {
      /** Migrations read by `vite.config.ts` and applied below. */
      TEST_MIGRATIONS: { name: string; queries: string[] }[];
    }
  }
}

/**
 * Applies the schema DDL generated from `src/db/schema.ts` to the test
 * database. Runs once per test file, before the tests. Each file starts from
 * the same schema.
 */
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
