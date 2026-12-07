/**
 * Node-side configuration shared by `cloudflare.config.ts` and
 * `vite.config.ts`.
 *
 * This module must stay dependency-free: `cloudflare.config.ts` is evaluated by
 * the `cf` CLI, and importing that file from Node would pull in the Worker
 * entrypoint and its `with { type: "cf-worker" }` import attribute.
 *
 * The runtime binding contract is `src/env.ts`; keep the names here in sync
 * with `cloudflare.config.ts`.
 */

const LOCAL_D1_ID = "1fb5df24-714c-4c1b-8caf-0de2abc3d456";
const LOCAL_OAUTH_KV_ID = "0b9f6f0e-4f8a-4a1d-9d7c-2f1b4a6c8e10";
const DEFAULT_PORT = 8787;
const DEFAULT_ORIGIN = `http://localhost:${DEFAULT_PORT}`;

/** Fixed values for the Worker test environment, never production secrets. */
const TEST_USER_KEK = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=";

export interface AppConfig {
  local: boolean;
  port: number;
  origin: string;
  /** Whether `/login` accepts new accounts. */
  registration: { open: boolean };
  worker: {
    name: string;
    queueName: string;
    instanceName: string;
    softwareVersion: string;
    compatibilityDate: string;
  };
  d1: { localId: string; productionId?: string };
  oauthKv: { localId: string; productionId?: string };
  test: { origin: string; userKek: string };
}

export function isLocalMode(mode: string | undefined): boolean {
  return mode === "development" || mode === "test";
}

/** Reads an optional environment variable as a trimmed, non-empty string. */
function envString(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value == null || value === "" ? undefined : value;
}

export function loadConfig(mode: string | undefined): AppConfig {
  const port = Number.parseInt(envString("PORT") ?? "", 10) || DEFAULT_PORT;
  const openRegistrations = envString("OPEN_REGISTRATIONS");

  return {
    local: isLocalMode(mode),
    port,
    origin: envString("INSTANCE_ORIGIN") ?? `http://localhost:${port}`,
    registration: {
      open:
        openRegistrations == null
          ? isLocalMode(mode)
          : openRegistrations === "true",
    },
    worker: {
      name: "fedifaas",
      queueName: "fedifaas-queue",
      instanceName: "FedifaaS",
      softwareVersion: "0.1.0",
      compatibilityDate: "2026-12-01",
    },
    d1: {
      localId: LOCAL_D1_ID,
      productionId: envString("PRODUCTION_D1_ID"),
    },
    oauthKv: {
      localId: LOCAL_OAUTH_KV_ID,
      productionId: envString("PRODUCTION_OAUTH_KV_ID"),
    },
    test: { origin: DEFAULT_ORIGIN, userKek: TEST_USER_KEK },
  };
}
