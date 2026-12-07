import type { Hono } from "hono";

import type { Env } from "./env.ts";

/**
 * Request-scoped values shared by route modules and middleware.
 *
 * Auth middleware will fill `user` and `token`. Keep this object small:
 * domain functions should receive explicit arguments instead of the whole
 * Hono context.
 */
export interface AppVariables {
  user?: unknown;
  token?: unknown;
  /** Per-request id shared by logs and error envelopes. */
  requestId?: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: AppVariables;
};

export type App = Hono<AppEnv>;
