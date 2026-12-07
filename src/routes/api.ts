import { Hono } from "hono";

import { misskeyUnknownEndpoint } from "../api/misskey/errors.ts";
import type { AppEnv } from "../types.ts";
import { mastodonV1Routes, mastodonV2Routes } from "./mastodon/index.ts";
import { miauthApiRoutes } from "./miauth.ts";
import { misskeyRoutes } from "./misskey/index.ts";

/**
 * `/api` namespace. Mount order inside this file is the compatibility
 * contract:
 *
 *   1. `/api/miauth`   MiAuth (Misskey login)
 *   2. `/api/v1`       Mastodon
 *   3. `/api/v2`       Mastodon
 *   4. `/api`          Misskey, plus a catch-all
 *
 * Each namespace owns its own unknown paths. That is why Mastodon and Misskey
 * both end with a catch-all: `/api/v1/...` must never fall through to the
 * Misskey handler, and no `/api/...` request may reach Fedify.
 */
export const apiRoutes = new Hono<AppEnv>();

apiRoutes.route("/miauth", miauthApiRoutes);
apiRoutes.route("/v1", mastodonV1Routes);
apiRoutes.route("/v2", mastodonV2Routes);
apiRoutes.route("/", misskeyRoutes);

// Safety net for `/api` itself if a sub-app declines the request. The Misskey
// catch-all normally answers first.
apiRoutes.all("*", misskeyUnknownEndpoint);
