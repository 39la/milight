import { Hono } from "hono";

import { misskeyUnknownEndpoint } from "../api/misskey/errors.ts";
import type { App, AppEnv } from "../types.ts";
import { activityPubRoutes } from "./activitypub.ts";
import { adminRoutes } from "./admin.ts";
import { apiRoutes } from "./api.ts";
import { healthRoutes } from "./health.ts";
import { fileRoutes } from "./files.ts";
import { loginRoutes } from "./auth/login.ts";
import { streamingRoutes } from "./streaming.ts";
import { miauthRoutes } from "./auth/miauth.ts";
import { oauthRoutes } from "./auth/oauth.ts";
import { webRoutes } from "./web.ts";
import { wellKnownRoutes } from "./well-known.ts";

/**
 * Builds the route tree. Registration order is part of the contract:
 *
 *   1. health / well-known / login / OAuth discovery
 *   2. operator endpoints (`/admin`)
 *   3. MiAuth consent page (`/miauth`)
 *   4. human-facing HTML (`/`, `/@handle`, `/users/:handle`)
 *   5. `/api` (MiAuth -> Mastodon v1/v2 -> Misskey)
 *   6. Fedify catch-all (ActivityPub)
 *
 * See `docs/architecture.md` for the reasons behind the order.
 */
export function createRoutes(): App {
  const routes = new Hono<AppEnv>();

  routes.route("/", healthRoutes);
  routes.route("/", fileRoutes);
  routes.route("/", wellKnownRoutes);
  routes.route("/", loginRoutes);
  routes.route("/", oauthRoutes);
  routes.route("/", adminRoutes);
  // Mounted at /miauth so `/:session` cannot shadow other single-segment
  // paths such as /api.
  routes.route("/miauth", miauthRoutes);
  routes.route("/", webRoutes);
  // WebSocket upgrades must be claimed before the `/api` facade (and before
  // the Fedify catch-all, which answers with ActivityPub documents).
  routes.route("/", streamingRoutes);
  // `/api` itself is not an endpoint. Answer it before mounting the API tree.
  routes.all("/api", misskeyUnknownEndpoint);
  routes.route("/api", apiRoutes);
  // Safety net. `/api` sub-apps own their namespaces, but a future refactor
  // could still let a request fall through. Keep every /api request away from
  // Fedify so clients get a JSON API error instead of an AP response.
  routes.all("/api/*", misskeyUnknownEndpoint);
  routes.route("/", activityPubRoutes);

  return routes;
}
