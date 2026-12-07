import { Hono } from "hono";

import { parseNotificationTypes } from "../../api/mastodon/params.ts";
import { presentNotifications } from "../../api/mastodon/present.ts";
import {
  clearNotifications,
  countUnreadNotifications,
  dismissNotification,
  listNotifications,
} from "../../db/notifications.ts";
import { loadNotificationViews } from "../../domain/views.ts";
import { stringArrayValue } from "../../lib/http.ts";
import type { AppEnv } from "../../types.ts";
import { requireUser, requireWrite, viewerOf } from "./shared.ts";

/** `/api/v1/notifications`. */
export const notificationsRoutes = new Hono<AppEnv>();

notificationsRoutes.get("/", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;

  const requested = parseNotificationTypes(
    stringArrayValue(
      { type: c.req.queries("types[]") ?? c.req.queries("types") ?? [] },
      "type",
    ),
  );
  // Mastodon has no reaction type; reactions surface as favourites.
  const types =
    requested.includes("favourite") && !requested.includes("reaction")
      ? [...requested, "reaction" as const]
      : requested;

  const requestedLimit = Number.parseInt(c.req.query("limit") ?? "", 10);
  const limit = Number.isFinite(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), 80)
    : 20;

  const rows = await listNotifications(c.env.DB, auth.user.id, {
    limit,
    maxId: c.req.query("max_id") ?? undefined,
    sinceId: c.req.query("min_id") ?? c.req.query("since_id") ?? undefined,
    types,
  });

  const views = await loadNotificationViews(c.env.DB, rows, viewerOf(auth));
  return c.json(presentNotifications(views, auth.origin));
});

notificationsRoutes.get("/unread_count", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  return c.json({
    count: await countUnreadNotifications(c.env.DB, auth.user.id),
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
