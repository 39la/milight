import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { notificationTypesForClient } from "../../api/misskey/notifications.ts";
import {
  presentHashtag,
  presentHashtagTrend,
} from "../../api/misskey/present.ts";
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
} from "../../db/notifications.ts";
import { findFollowBetween, listFollowingActors } from "../../db/follows.ts";

import {
  countTag,
  countTagUsers,
  listTrendingTags,
  searchTags,
} from "../../db/tags.ts";
import { authenticateMisskey } from "../../lib/auth.ts";
import { stringValue } from "../../lib/http.ts";
import {
  followingSchema,
  hashtagSearchSchema,
  hashtagShowSchema,
  notificationsQuerySchema,
} from "../../api/misskey/schemas.ts";
import { validate } from "../../api/validation.ts";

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

socialRoutes.post("/following/create", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;
  const parsedTarget = validate(followingSchema, params);
  if (!parsedTarget.ok) {
    return misskeyError(c, "INVALID_PARAM", parsedTarget.message);
  }
  const origin = resolveOrigin(c.env, c.req.raw);
  const target = await resolveActorById(
    c.env.DB,
    origin,
    parsedTarget.value.userId,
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
});

socialRoutes.post("/following/delete", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;
  const parsedTarget = validate(followingSchema, params);
  if (!parsedTarget.ok) {
    return misskeyError(c, "INVALID_PARAM", parsedTarget.message);
  }
  const origin = resolveOrigin(c.env, c.req.raw);
  const target = await resolveActorById(
    c.env.DB,
    origin,
    parsedTarget.value.userId,
  );
  if (target == null)
    return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);

  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  await unfollowActor(c.env, origin, session.user, actor, target);
  return c.json((await renderUsers(c, [target.id]))[0] ?? null);
});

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

socialRoutes.post("/notifications", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const parsedQuery = validate(notificationsQuerySchema, params);
  if (!parsedQuery.ok) {
    return misskeyError(c, "INVALID_PARAM", parsedQuery.message);
  }
  const pagination = parsePagination(params, 20, 100);
  const rows = await listNotifications(c.env.DB, session.user.id, {
    limit: pagination.limit,
    maxId: pagination.maxId,
    sinceId: pagination.sinceId,
    types: notificationTypesForClient(parsedQuery.value.includeTypes),
    excludeTypes: notificationTypesForClient(parsedQuery.value.excludeTypes),
  });
  if (parsedQuery.value.markAsRead !== false) {
    await markAllNotificationsRead(
      c.env.DB,
      session.user.id,
      new Date().toISOString(),
    );
  }
  return c.json(await renderNotifications(c, rows, null));
});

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

socialRoutes.post("/notifications/mark-as-read", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;

  const notificationId = stringValue(params, "notificationId");
  if (notificationId == null) {
    return misskeyError(c, "INVALID_PARAM", "notificationId is required.");
  }
  const updated = await markNotificationRead(
    c.env.DB,
    session.user.id,
    notificationId,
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
});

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

socialRoutes.post("/hashtags/search", async (c) => {
  const params = await readParams(c);
  const parsed = validate(hashtagSearchSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const { limit } = parsePagination(params, 10, 100);
  return c.json(await searchTags(c.env.DB, parsed.value.query ?? "", limit));
});

socialRoutes.post("/hashtags/show", async (c) => {
  const params = await readParams(c);
  const parsed = validate(hashtagShowSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const tag = parsed.value.tag;
  const [count, users] = await Promise.all([
    countTag(c.env.DB, tag),
    countTagUsers(c.env.DB, tag),
  ]);
  if (count === 0) {
    return misskeyError(c, "NO_SUCH_HASHTAG", "No such hashtag.", 404);
  }
  return c.json(presentHashtag(tag, count, users));
});

socialRoutes.post("/hashtags/list", async (c) => {
  const params = await readParams(c);
  const { limit } = parsePagination(params, 10, 100);
  const tags = await listTrendingTags(c.env.DB, limit);
  return c.json(tags.map((entry) => entry.tag));
});
