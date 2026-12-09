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
    plugins: [mode === "test" ? testPlugin(dev.test) : cloudflare()],
    server: {
      port: dev.port,
      strictPort: true,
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
