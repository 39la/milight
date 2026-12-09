/**
 * Types shared by the tracked example config, the git-ignored `config.ts`, and
 * the config loaders in `*.config.ts`.
 *
 * This file contains declarations only.
 */

/** Resource layout for one deployed environment. */
export interface EnvironmentConfig {
  /** Worker name. Also the `<name>.<subdomain>.workers.dev` label. */
  workerName: string;
  /** `INSTANCE_NAME` advertised through NodeInfo. */
  instanceName: string;
  /** Canonical origin baked into the Worker. */
  origin: string;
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
