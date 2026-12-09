/**
 * Development-only configuration and the fixed test bindings.
 *
 * Everything in this file is local: no Cloudflare resource IDs or production
 * secrets belong here. Deployment configuration lives in the git-ignored
 * `config.ts`.
 */

import type { EnvironmentConfig, TestConfig } from "./config.types.ts";

const DEFAULT_PORT = 8787;
const DEFAULT_TEST_ORIGIN = `http://localhost:${DEFAULT_PORT}`;

/** Local Miniflare identifiers; never registered with Cloudflare. */
const LOCAL_D1_ID = "1fb5df24-714c-4c1b-8caf-0de2abc3d456";
const LOCAL_OAUTH_KV_ID = "0b9f6f0e-4f8a-4a1d-9d7c-2f1b4a6c8e10";

/** Fixed value for tests, never a production secret. */
const TEST_USER_KEK = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=";

export interface DevConfig {
  port: number;
  worker: EnvironmentConfig;
  test: TestConfig;
}

export const testConfig: TestConfig = {
  origin: DEFAULT_TEST_ORIGIN,
  userKek: TEST_USER_KEK,
};

function envString(
  env: Record<string, string | undefined>,
  name: string,
): string | undefined {
  const value = env[name]?.trim();
  return value == null || value === "" ? undefined : value;
}

/** Reads `PORT` / `INSTANCE_ORIGIN` for `cf dev` and the Vite dev server. */
export function loadDevConfig(
  env: Record<string, string | undefined> = process.env,
): DevConfig {
  const port =
    Number.parseInt(envString(env, "PORT") ?? "", 10) || DEFAULT_PORT;
  return {
    port,
    worker: {
      workerName: "milight",
      instanceName: "milight",
      origin: envString(env, "INSTANCE_ORIGIN") ?? `http://localhost:${port}`,
      d1Id: LOCAL_D1_ID,
      oauthKvId: LOCAL_OAUTH_KV_ID,
      mediaBucket: "milight-media",
      queueName: "milight-queue",
    },
    test: testConfig,
  };
}
