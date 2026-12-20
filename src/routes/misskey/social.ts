import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import {
  presentFollowing,
  presentHashtag,
  presentHashtagTrend,
} from "../../api/misskey/present.ts";
import {
  followingSchema,
  followingUpdateSchema,
  hashtagSearchSchema,
  hashtagShowSchema,
  userIdBodySchema,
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
  markAllNotificationsRead,
} from "../../db/tables/notifications.ts";
import {
  acceptFollowBetween,
  findFollowBetween,
  listFollowingFollows,
  listPendingFollows,
  rejectFollowBetween,
  updateFollowNotification,
} from "../../db/tables/follows.ts";

import {
  countTag,
  countTagUsers,
  listTrendingTagsCached,
  searchTags,
} from "../../db/tables/tags.ts";
import { authenticateMisskey } from "../../lib/token-auth.ts";

import type { AppEnv } from "../../types.ts";
import { followActor, unfollowActor } from "../../domain/interactions.ts";
import { createNotification } from "../../domain/notifications.ts";
import { sendAccept, sendReject } from "../../ap/outbound.ts";

import {
  credentialError,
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
      return misskeyError(
        c,
        "FOLLOWEE_IS_YOURSELF",
        "You cannot follow yourself.",
      );
    }
    const existing = await findFollowBetween(c.env.DB, actor.id, target.id);
    if (existing != null) {
      return misskeyError(c, "ALREADY_FOLLOWING", "Already following.", 400);
    }
    await followActor(c.env, origin, session.user, actor, target, {
      withReplies: c.req.valid("json").withReplies,
    });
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
    const existing = await findFollowBetween(c.env.DB, actor.id, target.id);
    if (existing == null) {
      return misskeyError(c, "NOT_FOLLOWING", "You are not following.", 400);
    }
    await unfollowActor(c.env, origin, session.user, actor, target);
    return c.json((await renderUsers(c, [target.id]))[0] ?? null);
  },
);

socialRoutes.post("/following/list", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const pagination = parsePagination(params, 10, 100);

  let userId: string | null = null;
  if (parseUserRef(params) != null) {
    const user = await resolveUser(c.env.DB, origin, params);
    if (user == null)
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    userId = user.id;
  } else {
    const session = await authenticateMisskey(c, params);
    if (session == null) {
      return credentialError(c, params);
    }
    const actor = await ensureLocalActor(c.env.DB, session.user, origin);
    userId = actor.id;
  }

  const rows = await listFollowingFollows(c.env.DB, userId, {
    limit: pagination.limit,
    maxId: pagination.maxId,
    sinceId: pagination.sinceId,
    notification: params.notification === true,
  });
  const users = await renderUsers(
    c,
    rows.map((row) => row.followee_id),
  );
  const byId = new Map(users.map((user) => [String(user.id), user]));
  return c.json(
    rows.map((row) =>
      presentFollowing({
        id: row.id,
        createdAt: row.created_at,
        followeeId: row.followee_id,
        followerId: row.follower_id,
        followee: byId.get(row.followee_id),
      }),
    ),
  );
});

socialRoutes.post(
  "/following/update",
  misskeyJson(followingUpdateSchema),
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
    const input = c.req.valid("json");
    await updateFollowNotification(
      c.env.DB,
      actor.id,
      target.id,
      input.notify ?? null,
    );
    return c.body(null, 204);
  },
);

socialRoutes.post("/following/requests/list", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  const pagination = parsePagination(params, 10, 100);
  const rows = await listPendingFollows(c.env.DB, actor.id, {
    limit: pagination.limit,
    maxId: pagination.maxId,
    sinceId: pagination.sinceId,
  });
  const users = await renderUsers(
    c,
    rows.map((row) => row.follower_id),
  );
  const byId = new Map(users.map((user) => [String(user.id), user]));
  return c.json(
    rows.map((row) =>
      presentFollowing({
        id: row.id,
        createdAt: row.created_at,
        followeeId: row.followee_id,
        followerId: row.follower_id,
        follower: byId.get(row.follower_id),
      }),
    ),
  );
});

socialRoutes.post(
  "/following/requests/accept",
  misskeyJson(userIdBodySchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;
    const origin = resolveOrigin(c.env, c.req.raw);
    const follower = await resolveActorById(
      c.env.DB,
      origin,
      c.req.valid("json").userId,
    );
    if (follower == null)
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    const actor = await ensureLocalActor(c.env.DB, session.user, origin);
    const follow = await findFollowBetween(c.env.DB, follower.id, actor.id);
    if (follow == null || follow.state !== "pending") {
      return misskeyError(c, "NO_SUCH_USER", "No such follow request.", 404);
    }
    const now = new Date().toISOString();
    await acceptFollowBetween(c.env.DB, follower.id, actor.id, now);
    if (follower.domain != null) {
      await sendAccept(
        c.env,
        origin,
        session.user,
        actor,
        follower,
        follow.uri,
      );
    }
    if (follower.user_id != null) {
      await createNotification(c.env, {
        id: crypto.randomUUID(),
        userId: follower.user_id,
        actorId: actor.id,
        type: "followRequestAccepted",
        postId: null,
        createdAt: now,
      });
    }
    await createNotification(c.env, {
      id: crypto.randomUUID(),
      userId: session.user.id,
      actorId: follower.id,
      type: "follow",
      postId: null,
      createdAt: now,
    });
    return c.json((await renderUsers(c, [follower.id]))[0] ?? null);
  },
);

socialRoutes.post(
  "/following/requests/reject",
  misskeyJson(userIdBodySchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;
    const origin = resolveOrigin(c.env, c.req.raw);
    const follower = await resolveActorById(
      c.env.DB,
      origin,
      c.req.valid("json").userId,
    );
    if (follower == null)
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    const actor = await ensureLocalActor(c.env.DB, session.user, origin);
    const follow = await findFollowBetween(c.env.DB, follower.id, actor.id);
    if (follow == null || follow.state !== "pending") {
      return misskeyError(c, "NO_SUCH_USER", "No such follow request.", 404);
    }
    await rejectFollowBetween(c.env.DB, follower.id, actor.id);
    if (follower.domain != null) {
      await sendReject(
        c.env,
        origin,
        session.user,
        actor,
        follower,
        follow.uri,
      );
    }
    return c.json((await renderUsers(c, [follower.id]))[0] ?? null);
  },
);

socialRoutes.post(
  "/following/requests/cancel",
  misskeyJson(userIdBodySchema),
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
    return c.body(null, 204);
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
  return c.json(
    presentHashtagTrend(await listTrendingTagsCached(c.env.DB, limit)),
  );
}

socialRoutes.post("/hashtags/trend", hashtagsTrend);
socialRoutes.get("/hashtags/trend", hashtagsTrend);

socialRoutes.post(
  "/hashtags/search",
  misskeyJson(hashtagSearchSchema),
  async (c) => {
    const params = await readParams(c);
    const { limit } = parsePagination(params, 10, 100);
    const input = c.req.valid("json");
    return c.json(
      await searchTags(
        c.env.DB,
        input.query,
        limit,
        Math.max(input.offset ?? 0, 0),
      ),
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
  const offset = Math.max(Number(params.offset ?? 0), 0);
  const tags = await listTrendingTagsCached(c.env.DB, limit + offset);
  return c.json(
    tags
      .slice(offset, offset + limit)
      .map((entry) => presentHashtag(entry.tag, entry.count, entry.usersCount)),
  );
});
