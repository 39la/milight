import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { loadDevConfig } from "./config.dev.ts";
import { config } from "./config.ts";
import type { AppEnvironment, EnvironmentConfig } from "./config.types.ts";

/**
 * Deployment layout (resource IDs live in the git-ignored `config.ts`):
 *
 *   production  milight          https://milight.saqula.workers.dev
 *   preview     milight-preview  https://milight-preview.saqula.workers.dev
 *   development local Miniflare  (cf dev)
 *
 * The two deployed environments use separate D1, KV, R2, and Queue resources;
 * only `USER_KEK` is a secret. Deploy with:
 *
 *   bun run deploy:prod
 *   bun run deploy:preview
 */

const SOFTWARE_VERSION = "0.1.0";
const COMPATIBILITY_DATE = "2026-12-01";

// Asset-first routing keeps the SPA fast; anything that belongs to the API or
// federation is sent to the Worker first.
const RUN_WORKER_FIRST = [
  "/api/*",
  "/streaming*",
  "/miauth/*",
  "/oauth/*",
  "/login*",
  "/.well-known/*",
  "/nodeinfo*",
  "/users/*",
  "/health*",
  "/admin/*",
  "/url*",
  "/files/*",
  "/emoji/*",
  "/proxy/*",
];

function envString(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value == null || value === "" ? undefined : value;
}

/**
 * `cf` uses `development` for `cf dev`, `preview` for
 * `cf build/deploy --mode preview`, and no mode for API commands. Everything
 * that is not explicitly local or preview is treated as production.
 */
function resolveEnvironment(mode: string | undefined): AppEnvironment {
  if (mode === "development" || mode === "test") return "development";
  if (mode === "preview") return "preview";
  return "production";
}

/** Open registration by default in development; invite-only when deployed. */
function openRegistrations(environment: AppEnvironment): boolean {
  const override = envString("OPEN_REGISTRATIONS");
  if (override != null) return override === "true";
  return environment === "development";
}

function environmentFor(mode: string | undefined): {
  environment: AppEnvironment;
  worker: EnvironmentConfig;
} {
  const environment = resolveEnvironment(mode);
  if (environment === "development") {
    return { environment, worker: loadDevConfig().worker };
  }
  return { environment, worker: config[environment] };
}

export default defineConfig(({ mode }) => {
  const { environment, worker } = environmentFor(mode);

  return {
    worker: {
      name: worker.workerName,
      workersDev: true,
      // Each environment already has its own Worker. Version preview URLs
      // would mix historical builds with that Worker's live D1/KV/R2, so keep
      // them off; use `bun run deploy:preview` for the isolated environment.
      previewUrls: false,
      exports: {
        StreamingHub: exports.durableObject({ storage: "sqlite" }),
      },
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: ["nodejs_compat"],
      entrypoint,
      observability: {
        enabled: true,
        logs: {
          enabled: true,
          invocationLogs: true,
          persist: true,
        },
        traces: {
          enabled: true,
          persist: true,
        },
        issues: {
          enabled: true,
        },
      },
      assets: {
        notFoundHandling: "single-page-application",
        runWorkerFirst: RUN_WORKER_FIRST,
      },
      env: {
        DB: bindings.d1({ name: worker.workerName, id: worker.d1Id }),
        // OAuth clients, grants, codes, and access tokens. The provider stores
        // only hashes; see docs/design/auth.md.
        OAUTH_KV: bindings.kv({ id: worker.oauthKvId }),
        QUEUE: bindings.queue({ name: worker.queueName }),
        STREAMING: bindings.durableObject({
          worker: worker.workerName,
          exportName: "StreamingHub",
        }),
        MEDIA: bindings.r2({ name: worker.mediaBucket }),
        INSTANCE_NAME: bindings.text(worker.instanceName),
        SOFTWARE_VERSION: bindings.text(SOFTWARE_VERSION),
        // Baked in per environment so a misconfigured shell cannot point the
        // Worker at another origin. Change it in `config.ts` and redeploy.
        INSTANCE_ORIGIN: bindings.text(worker.origin),
        OPEN_REGISTRATIONS: bindings.text(
          String(openRegistrations(environment)),
        ),
        USER_KEK: bindings.secret(),
      },
      triggers: [
        triggers.queue({
          name: worker.queueName,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 5,
        }),
      ],
    },
  };
});
