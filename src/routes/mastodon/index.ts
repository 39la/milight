import { Hono } from "hono";

import { mastodonNotFound } from "../../api/mastodon/errors.ts";
import type { AppEnv } from "../../types.ts";
import { accountsRoutes } from "./accounts.ts";
import { appsRoutes } from "./apps.ts";
import { collectionRoutes } from "./collections.ts";
import { instanceRoutes } from "./instance.ts";
import { notificationsRoutes } from "./notifications.ts";
import { statusesRoutes } from "./statuses.ts";
import { timelinesRoutes } from "./timelines.ts";

/**
 * Mastodon-compatible facade.
 *
 * Mount order matters: the sub-apps are independent, and the catch-all must
 * stay last so unknown `/api/v1/*` paths answer with the Mastodon error shape
 * instead of falling through to the Misskey routes.
 */
export const mastodonV1Routes = new Hono<AppEnv>();

mastodonV1Routes.route("/apps", appsRoutes);
mastodonV1Routes.route("/instance", instanceRoutes);
mastodonV1Routes.route("/accounts", accountsRoutes);
mastodonV1Routes.route("/statuses", statusesRoutes);
mastodonV1Routes.route("/timelines", timelinesRoutes);
mastodonV1Routes.route("/notifications", notificationsRoutes);
mastodonV1Routes.route("/", collectionRoutes);

mastodonV1Routes.all("*", mastodonNotFound);

export { mastodonV2Routes } from "./v2.ts";
