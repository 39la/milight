import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { loadDevConfig } from "./config.dev.ts";
import { config } from "./config.ts";
import type { AppEnvironment, EnvironmentConfig } from "./config.types.ts";

/**
 * Deployment layout (resource IDs and domains live in the git-ignored
 * `config.ts`):
 *
 *   production  <workerName>          canonical `origin`
 *   preview     <workerName>-preview  isolated resources
 *   development local Miniflare       (cf dev)
 *
 * `domains` attaches owned domains and `workersDev` decides whether the
 * `<name>.<account>.workers.dev` URL keeps serving the app. WebAuthn settings
 * derive from both, so custom domains and workers.dev can share passkeys
 * through Related Origin Requests.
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
  "/inbox*",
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

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Normalizes a WebAuthn origin. Production is HTTPS-only; local development is
 * the one place where `http://localhost` is allowed.
 */
function passkeyOrigin(value: string, label: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label}: expected an absolute URL, got "${value}"`);
  }
  if (
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error(
      `${label}: expected an origin without a path, got "${value}"`,
    );
  }
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    throw new Error(`${label}: expected an https origin, got "${value}"`);
  }
  return url.origin;
}

function attachedDomains(worker: EnvironmentConfig): string[] {
  return (worker.domains ?? [])
    .map((domain) => domain.trim())
    .filter((domain) => domain !== "");
}

/**
 * Derives the WebAuthn relying-party settings baked into the Worker.
 *
 * `origin` is the canonical origin. Attached `domains` and explicit
 * `passkey.allowedOrigins` are accepted as extra origins. The RP ID defaults to
 * the canonical hostname so `/.well-known/webauthn` is served by the host that
 * owns the passkeys. Origins the RP ID does not cover are served as related
 * origins; see `src/lib/webauthn.ts`.
 */
function passkeySettings(worker: EnvironmentConfig): {
  canonical: string;
  rpId: string;
  rpName: string;
  allowedOrigins: string[];
} {
  const canonical = passkeyOrigin(worker.origin, `${worker.workerName}.origin`);
  const allowed = new Set([canonical]);
  for (const domain of attachedDomains(worker)) {
    allowed.add(
      passkeyOrigin(`https://${domain}`, `${worker.workerName}.domains`),
    );
  }
  for (const origin of worker.passkey?.allowedOrigins ?? []) {
    allowed.add(
      passkeyOrigin(origin, `${worker.workerName}.passkey.allowedOrigins`),
    );
  }
  return {
    canonical,
    rpId: worker.passkey?.rpId?.trim() || new URL(canonical).hostname,
    rpName: worker.passkey?.rpName?.trim() || worker.instanceName,
    allowedOrigins: [...allowed],
  };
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
  const domains = attachedDomains(worker);
  const passkey = passkeySettings(worker);
  if (worker.workersDev === false && domains.length === 0) {
    throw new Error(
      `${worker.workerName}: workersDev cannot be disabled without attached domains`,
    );
  }
  const canonicalHost = new URL(passkey.canonical).hostname;
  const onWorkersDev =
    canonicalHost === "workers.dev" || canonicalHost.endsWith(".workers.dev");
  const originIsAttached = domains.some(
    (domain) =>
      passkeyOrigin(`https://${domain}`, `${worker.workerName}.domains`) ===
      passkey.canonical,
  );
  // A canonical origin that is neither workers.dev nor an attached domain is
  // unreachable. This catches configuring `origin` for a custom domain
  // without also adding it to `domains`.
  if (environment !== "development" && !onWorkersDev && !originIsAttached) {
    throw new Error(
      `${worker.workerName}: origin (${worker.origin}) is neither a workers.dev URL ` +
        "nor one of the attached domains",
    );
  }
  // Without workers.dev the Worker is only reachable on the domains it
  // attaches, so the canonical origin has to be one of them. This catches the
  // common mistake of attaching a domain without moving `origin` off
  // workers.dev, which would leave the RP ID's well-known unreachable.
  if (domains.length > 0 && worker.workersDev !== true && !originIsAttached) {
    throw new Error(
      `${worker.workerName}: origin (${worker.origin}) must be one of the attached domains ` +
        "when workersDev is not enabled; set workersDev: true to keep the workers.dev URL",
    );
  }

  return {
    worker: {
      name: worker.workerName,
      // Attaching a custom domain normally means the workers.dev URL should
      // stop serving the app; keep it only when explicitly requested.
      domains: domains.length === 0 ? undefined : domains,
      workersDev: worker.workersDev ?? domains.length === 0,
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
        // WebAuthn relying party. Allowed origins cover every host the app is
        // served from; origins the RP ID does not cover are published as
        // related origins for browsers using the workers.dev URL.
        PASSKEY_RP_ID: bindings.text(passkey.rpId),
        PASSKEY_RP_NAME: bindings.text(passkey.rpName),
        PASSKEY_ALLOWED_ORIGINS: bindings.text(
          JSON.stringify(passkey.allowedOrigins),
        ),
        OPEN_REGISTRATIONS: bindings.text(
          String(openRegistrations(environment)),
        ),
        USER_KEK: bindings.secret(),
        // Local verification lab only (bun run dev:lab sets
        // MILIGHT_LAB_STATE). milight.test / misskey.test resolve to loopback
        // / private container addresses, which Fedify rejects unless this is
        // enabled. Normal dev and deployed environments never set it.
        ...(environment === "development" &&
        process.env.MILIGHT_LAB_STATE != null
          ? { ALLOW_PRIVATE_ADDRESSES: bindings.text("true") }
          : {}),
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
