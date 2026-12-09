// SPDX-License-Identifier: AGPL-3.0-or-later

import { cloudflareTest } from "@cloudflare/vitest-plugin";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

import { loadConfig } from "../../config.ts";
import * as schema from "../../src/db/schema.ts";

/**
 * Runs Misskey backend e2e files against this Worker.
 *
 *   MISSKEY_DIR=/path/to/misskey \
 *     bunx vitest run --config test/upstream/vitest.config.ts api-visibility
 *
 * `MISSKEY_DIR` must point to a checkout matching `frontend/misskey/lock.json`.
 * The path is intentionally explicit: this harness does not assume any
 * git-ignored local cache directory.
 *
 * `../utils.js` in the upstream tests is aliased to `./utils.ts`, which seeds
 * accounts directly and calls `app.request()`. Files that import `@/...`
 * backend internals or need admin endpoints will not run.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const misskeyDirEnv = process.env.MISSKEY_DIR;
if (misskeyDirEnv == null || misskeyDirEnv === "") {
  throw new Error(
    "MISSKEY_DIR must point to the Misskey checkout to run upstream e2e tests",
  );
}
const misskeyDir = path.resolve(misskeyDirEnv);
const e2eDir = path.join(misskeyDir, "packages/backend/test/e2e");
if (!existsSync(e2eDir)) {
  throw new Error(`MISSKEY_DIR is not a Misskey checkout: ${misskeyDir}`);
}
const config = loadConfig("test");

async function d1SchemaStatements(): Promise<string[]> {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  return await generateSQLiteMigration(empty, current);
}

export default defineConfig({
  plugins: [
    {
      name: "misskey-e2e-utils",
      enforce: "pre",
      resolveId(source, importer) {
        if (
          source === "../utils.js" &&
          importer != null &&
          importer.startsWith(e2eDir + path.sep)
        ) {
          return path.join(here, "utils.ts");
        }
        return null;
      },
    },
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: [
            { name: "0000_schema.sql", queries: await d1SchemaStatements() },
          ],
          OPEN_REGISTRATIONS: "true",
          USER_KEK: config.test.userKek,
          INSTANCE_ORIGIN: config.test.origin,
        },
      },
    })),
  ],
  server: {
    fs: {
      allow: [root, misskeyDir],
    },
  },
  test: {
    include: [path.join(e2eDir, "*.ts")],
    setupFiles: [path.join(root, "test/setup.ts")],
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
