import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { notificationTypesForClient } from "../../api/misskey/notifications.ts";
import {
  presentHashtag,
  presentHashtagTrend,
} from "../../api/misskey/present.ts";
import {
  followingSchema,
  hashtagSearchSchema,
  hashtagShowSchema,
  notificationMarkReadSchema,
  notificationsQuerySchema,
} from "../../api/misskey/schemas.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import {
  parsePagination,
  parseUserRef,
  readParams,
} from "../../api/misskey/params.ts";
import { ensureLocalActor } from "../../domain/actors.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import {
  clearNotifications,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../../db/tables/notifications.ts";
import {
  findFollowBetween,
  listFollowingActors,
} from "../../db/tables/follows.ts";

import {
  countTag,
  countTagUsers,
  listTrendingTags,
  searchTags,
} from "../../db/tables/tags.ts";
import { authenticateMisskey } from "../../lib/token-auth.ts";

import type { AppEnv } from "../../types.ts";
import { followActor, unfollowActor } from "../../domain/interactions.ts";

import {
  renderNotifications,
  renderUsers,
  requireAuth,
  requireWriteScope,
  resolveActorById,
  resolveUser,
} from "./shared.ts";

/** Following, notifications, and hashtags. */
export const socialRoutes = new Hono<AppEnv>();

socialRoutes.post(
  "/following/create",
  misskeyJson(followingSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;
    const origin = resolveOrigin(c.env, c.req.raw);
    const target = await resolveActorById(
      c.env.DB,
      origin,
      c.req.valid("json").userId,
    );
    if (target == null)
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);

    const actor = await ensureLocalActor(c.env.DB, session.user, origin);
    if (actor.id === target.id) {
      return misskeyError(c, "INVALID_PARAM", "cannot follow yourself.");
    }
    const existing = await findFollowBetween(c.env.DB, actor.id, target.id);
    if (existing != null) {
      return misskeyError(c, "ALREADY_FOLLOWING", "Already following.", 400);
    }
    await followActor(c.env, origin, session.user, actor, target);
    return c.json((await renderUsers(c, [target.id]))[0] ?? null);
  },
);

socialRoutes.post(
  "/following/delete",
  misskeyJson(followingSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;
    const origin = resolveOrigin(c.env, c.req.raw);
    const target = await resolveActorById(
      c.env.DB,
      origin,
      c.req.valid("json").userId,
    );
    if (target == null)
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);

    const actor = await ensureLocalActor(c.env.DB, session.user, origin);
    await unfollowActor(c.env, origin, session.user, actor, target);
    return c.json((await renderUsers(c, [target.id]))[0] ?? null);
  },
);

socialRoutes.post("/following/list", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const { limit } = parsePagination(params, 30, 100);

  let userId: string | null = null;
  if (parseUserRef(params) != null) {
    const user = await resolveUser(c.env.DB, origin, params);
    if (user == null)
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    userId = user.id;
  } else {
    const session = await authenticateMisskey(c, params);
    if (session == null) {
      return misskeyError(
        c,
        "AUTHENTICATION_REQUIRED",
        "Authentication required.",
        401,
      );
    }
    const actor = await ensureLocalActor(c.env.DB, session.user, origin);
    userId = actor.id;
  }

  const ids = await listFollowingActors(c.env.DB, userId, limit);
  return c.json(await renderUsers(c, ids));
});

socialRoutes.post(
  "/notifications",
  misskeyJson(notificationsQuerySchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const input = c.req.valid("json");
    const pagination = parsePagination(params, 20, 100);
    const rows = await listNotifications(c.env.DB, session.user.id, {
      limit: pagination.limit,
      maxId: pagination.maxId,
      sinceId: pagination.sinceId,
      types: notificationTypesForClient(input.includeTypes),
      excludeTypes: notificationTypesForClient(input.excludeTypes),
    });
    if (input.markAsRead !== false) {
      await markAllNotificationsRead(
        c.env.DB,
        session.user.id,
        new Date().toISOString(),
      );
    }
    return c.json(await renderNotifications(c, rows, null));
  },
);

socialRoutes.post("/notifications/mark-all-as-read", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;
  await markAllNotificationsRead(
    c.env.DB,
    session.user.id,
    new Date().toISOString(),
  );
  return c.json({});
});

socialRoutes.post(
  "/notifications/mark-as-read",
  misskeyJson(notificationMarkReadSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;

    const updated = await markNotificationRead(
      c.env.DB,
      session.user.id,
      c.req.valid("json").notificationId,
      new Date().toISOString(),
    );
    if (!updated) {
      return misskeyError(
        c,
        "NO_SUCH_NOTIFICATION",
        "No such notification.",
        404,
      );
    }
    return c.json({});
  },
);

socialRoutes.post("/notifications/flush", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;
  await clearNotifications(c.env.DB, session.user.id);
  return c.json({});
});

async function hashtagsTrend(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const { limit } = parsePagination(params, 10, 100);
  return c.json(presentHashtagTrend(await listTrendingTags(c.env.DB, limit)));
}

socialRoutes.post("/hashtags/trend", hashtagsTrend);
socialRoutes.get("/hashtags/trend", hashtagsTrend);

socialRoutes.post(
  "/hashtags/search",
  misskeyJson(hashtagSearchSchema),
  async (c) => {
    const params = await readParams(c);
    const { limit } = parsePagination(params, 10, 100);
    return c.json(
      await searchTags(c.env.DB, c.req.valid("json").query ?? "", limit),
    );
  },
);

socialRoutes.post(
  "/hashtags/show",
  misskeyJson(hashtagShowSchema),
  async (c) => {
    const tag = c.req.valid("json").tag;
    const [count, users] = await Promise.all([
      countTag(c.env.DB, tag),
      countTagUsers(c.env.DB, tag),
    ]);
    if (count === 0) {
      return misskeyError(c, "NO_SUCH_HASHTAG", "No such hashtag.", 404);
    }
    return c.json(presentHashtag(tag, count, users));
  },
);

socialRoutes.post("/hashtags/list", async (c) => {
  const params = await readParams(c);
  const { limit } = parsePagination(params, 10, 100);
  const tags = await listTrendingTags(c.env.DB, limit);
  return c.json(tags.map((entry) => entry.tag));
});
