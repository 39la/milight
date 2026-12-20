import { Hono } from "hono";

import {
  parseNotificationTypes,
  parsePagination,
} from "../../api/mastodon/params.ts";
import { presentNotifications } from "../../api/mastodon/present.ts";
import {
  MASTODON_HIDDEN_NOTIFICATION_TYPES,
  storageNotificationTypesForMastodonFilter,
} from "../../api/mastodon/notifications.ts";
import {
  clearNotifications,
  countUnreadNotifications,
  dismissNotification,
  listNotifications,
} from "../../db/tables/notifications.ts";
import { loadNotificationViews } from "../../domain/views.ts";
import { stringArrayValue } from "../../lib/http.ts";
import type { AppEnv } from "../../types.ts";
import { requireUser, requireWrite, viewerOf } from "./shared.ts";

/** `/api/v1/notifications`. */
export const notificationsRoutes = new Hono<AppEnv>();

notificationsRoutes.get("/", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;

  const rawTypes = stringArrayValue(
    { type: c.req.queries("types[]") ?? c.req.queries("types") ?? [] },
    "type",
  );
  const requested = parseNotificationTypes(rawTypes);
  // An explicit but unsupported/unknown filter matches nothing rather than
  // everything. Reply/quote notifications are mentions on Mastodon, and
  // Misskey reactions surface as favourites.
  let types:
    | ReturnType<typeof storageNotificationTypesForMastodonFilter>
    | undefined;
  if (rawTypes.length > 0) {
    types = storageNotificationTypesForMastodonFilter(requested);
    if (types.length === 0) return c.json([]);
  }

  const pagination = parsePagination(c.req.query(), 20, 80);
  const rows = await listNotifications(c.env.DB, auth.user.id, {
    limit: pagination.limit,
    maxId: pagination.maxId,
    sinceId: pagination.sinceId,
    ...(types == null ? {} : { types }),
  });

  const views = await loadNotificationViews(c.env.DB, rows, viewerOf(auth));
  return c.json(presentNotifications(views, auth.origin));
});

notificationsRoutes.get("/unread_count", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  return c.json({
    count: await countUnreadNotifications(c.env.DB, auth.user.id, {
      excludeTypes: MASTODON_HIDDEN_NOTIFICATION_TYPES,
    }),
  });
});

notificationsRoutes.post("/clear", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireWrite(c, auth.session);
  if (denied != null) return denied;
  await clearNotifications(c.env.DB, auth.user.id);
  return c.json({});
});

notificationsRoutes.post("/:id/dismiss", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireWrite(c, auth.session);
  if (denied != null) return denied;
  await dismissNotification(c.env.DB, auth.user.id, c.req.param("id") ?? "");
  return c.json({});
});
