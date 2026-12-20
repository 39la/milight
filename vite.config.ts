import { cloudflare } from "@cloudflare/vite-plugin";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import {
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from "drizzle-kit/api";
import { defineConfig } from "vite-plus";

import { loadDevConfig } from "./config.dev.ts";
import type { TestConfig } from "./config.types.ts";
import * as schema from "./src/db/schema.ts";

/** Builds the test database DDL from `src/db/schema.ts`. */
async function d1SchemaStatements(): Promise<string[]> {
  const empty = await generateSQLiteDrizzleJson({});
  const current = await generateSQLiteDrizzleJson(schema);
  return await generateSQLiteMigration(empty, current);
}

/**
 * The test database is built from `src/db/schema.ts`, not from a checked-in
 * migration directory. `test/setup.ts` applies the DDL.
 */
function testPlugin(test: TestConfig) {
  return cloudflareTest(async () => ({
    config: true,
    miniflare: {
      bindings: {
        TEST_MIGRATIONS: [
          {
            name: "0000_schema.sql",
            queries: await d1SchemaStatements(),
          },
        ],
        OPEN_REGISTRATIONS: "true",
        USER_KEK: test.userKek,
        INSTANCE_ORIGIN: test.origin,
      },
    },
  }));
}

export default defineConfig(({ mode }) => {
  const dev = loadDevConfig();

  return {
    resolve:
      mode === "development"
        ? {
            alias: {
              // See lab/shims/node-process.ts: work around the dev module
              // fallback rejecting node:process when Fedify is loaded.
              "node:process": new URL(
                "./lab/shims/node-process.ts",
                import.meta.url,
              ).pathname,
            },
          }
        : undefined,
    plugins: [
      mode === "test"
        ? testPlugin(dev.test)
        : cloudflare(
            // The verification lab keeps its D1 / KV state separate from the
            // developer's default .cloudflare/state so it can be reset freely.
            process.env.MILIGHT_LAB_STATE
              ? { persistState: { path: process.env.MILIGHT_LAB_STATE } }
              : undefined,
          ),
    ],
    server: {
      port: dev.port,
      strictPort: true,
      // The local federation lab (lab/) reaches cf dev through Caddy as
      // https://milight.test. Vite rejects unknown Host headers by default.
      allowedHosts: ["milight.test", "localhost", "127.0.0.1"],
    },
    test: {
      // Federation tests import @fedify/vocab; loading it in every Vitest
      // worker exhausts the pool. They run separately via `test:federation`.
      include:
        process.env.FEDERATION_TESTS === "1"
          ? ["test/ap/federation.ap-test.ts"]
          : ["test/**/*.test.ts"],
      setupFiles: ["./test/setup.ts"],
      coverage: {
        provider: "istanbul",
        include: ["src/**/*.ts"],
        exclude: ["src/**/*.d.ts"],
        reporter: ["text", "html", "lcov"],
        reportsDirectory: "coverage",
      },
    },
    fmt: {
      useTabs: false,
      tabWidth: 2,
      printWidth: 80,
      ignorePatterns: ["docs/**", ".saqula/**", "migrations/**"],
    },
    lint: {
      options: { typeAware: true, typeCheck: true },
    },
  };
});
