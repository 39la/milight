// SPDX-License-Identifier: AGPL-3.0-or-later

import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite-plus";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Opt-in federation E2E suite that drives the running verification lab
 * (upstream Misskey + cf dev). Run with `bun run test:lab`; not part of the
 * default Workers Vitest run.
 */
export default defineConfig({
  root: path.resolve(here, ".."),
  test: {
    include: ["lab/e2e/**/*.test.ts"],
    setupFiles: ["lab/e2e/setup.ts"],
    testTimeout: 75_000,
    hookTimeout: 45_000,
  },
});
