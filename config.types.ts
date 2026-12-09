/**
 * Types shared by the tracked example config, the git-ignored `config.ts`, and
 * the config loaders in `*.config.ts`.
 *
 * This file contains declarations only.
 */

/**
 * WebAuthn relying-party settings.
 *
 * The RP ID scopes passkeys; it cannot be changed without invalidating every
 * registered passkey. Allowed origins are the origins accepted in
 * `clientDataJSON.origin`. Origins that the RP ID does not cover are published
 * as related origins at `https://<rpId>/.well-known/webauthn`.
 */
export interface PasskeyConfig {
  /** RP ID. Defaults to the hostname of `origin`. */
  rpId?: string;
  /** Name shown by authenticators. Defaults to `instanceName`. */
  rpName?: string;
  /**
   * Extra origins accepted in WebAuthn responses, such as the workers.dev URL
   * when the canonical origin is a custom domain. `origin` and `domains` are
   * always included.
   */
  allowedOrigins?: string[];
}

/** Resource layout for one deployed environment. */
export interface EnvironmentConfig {
  /** Worker name. Also the `<name>.<subdomain>.workers.dev` label. */
  workerName: string;
  /** `INSTANCE_NAME` advertised through NodeInfo. */
  instanceName: string;
  /** Canonical origin baked into the Worker. */
  origin: string;
  /**
   * Custom domains attached to the Worker (`cf` `domains`). Each one is served
   * over HTTPS and accepted as a WebAuthn origin.
   */
  domains?: string[];
  /**
   * Keep `<workerName>.<account>.workers.dev` enabled. Defaults to false when
   * `domains` is set, matching `cf`. A custom domain does not add the
   * workers.dev origin to the Worker's bindings; list it in
   * `passkey.allowedOrigins` when both should serve passkeys.
   */
  workersDev?: boolean;
  /** WebAuthn relying-party settings. */
  passkey?: PasskeyConfig;
  /** D1 database created with `cf d1 create`. */
  d1Id: string;
  /** KV namespace created with `cf kv namespaces create`. */
  oauthKvId: string;
  /** R2 bucket created with `cf r2 buckets create`. */
  mediaBucket: string;
  /** Queue created with `cf queues create`. */
  queueName: string;
}

export type DeployEnvironment = "production" | "preview";
export type AppEnvironment = DeployEnvironment | "development";

/** Shape of the git-ignored `config.ts`. */
export interface DeployConfig {
  production: EnvironmentConfig;
  preview: EnvironmentConfig;
}

/** Fixed bindings used by the test environment. */
export interface TestConfig {
  origin: string;
  userKek: string;
}
