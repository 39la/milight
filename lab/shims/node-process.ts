// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Dev-only stand-in for `node:process` in the Vite dev module runner.
//
// The Cloudflare Vite plugin's module fallback rejects `node:process` in
// `cf dev` (the Workers runtime still exposes `process` through
// nodejs_compat at runtime). Fedify's vocab-runtime imports the default
// export only to read `process.versions`, so re-exporting the runtime global
// keeps the dev bundle working without touching production builds.
const runtimeProcess = (globalThis as { process?: unknown }).process;

export default runtimeProcess;
export const env =
  (runtimeProcess as { env?: Record<string, string | undefined> })?.env ?? {};
export const versions =
  (runtimeProcess as { versions?: Record<string, string> })?.versions ?? {};
export const argv = (runtimeProcess as { argv?: string[] })?.argv ?? [];
