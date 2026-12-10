import { Hono } from "hono";
import type { Context } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { notificationTypesForClient } from "../../api/misskey/notifications.ts";
import {
  iUpdateSchema,
  notificationsQuerySchema,
  userIdBodySchema,
} from "../../api/misskey/schemas.ts";
import { usernameSchema } from "../../lib/username.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import { validate } from "../../api/validation.ts";
import { numberValue } from "../../lib/http.ts";
import {
  parsePagination,
  parseUserRef,
  readParams,
} from "../../api/misskey/params.ts";
import { findActorById, updateActorProfile } from "../../db/tables/actors.ts";
import { loadMisskeyCounts } from "../../domain/accounts.ts";
import { serializeUser } from "../../api/misskey/serializers.ts";
import { listAchievements } from "../../db/tables/achievements.ts";
import {
  findFollowBetween,
  listFollowerActors,
  listFollowingActors,
} from "../../db/tables/follows.ts";
import {
  listNotifications,
  markAllNotificationsRead,
} from "../../db/tables/notifications.ts";
import { listPostsByActor } from "../../db/tables/posts.ts";
import { filterVisiblePosts } from "../../domain/visibility.ts";
import { listAnnouncesByActors } from "../../db/tables/announces.ts";
import { listFavouritePosts } from "../../db/tables/favourites.ts";
import { findPostsByIds } from "../../db/tables/posts.ts";
import { listReactedPostIds } from "../../db/tables/emoji-reactions.ts";
import {
  findUserById,
  findUserByUsername,
  listUsers,
  updateUserProfile,
} from "../../db/tables/users.ts";
import { findFileById } from "../../db/tables/files.ts";
import { ensureLocalActor } from "../../domain/actors.ts";
import { authenticateMisskey, type AuthSession } from "../../lib/token-auth.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import {
  presentAchievements,
  presentRelation,
  presentRenoteNote,
} from "../../api/misskey/present.ts";
import { loadActorEmojis, loadRelationship } from "../../domain/views.ts";
import {
  optionalActor,
  optionalActorId,
  renderGroupedNotifications,
  renderNotes,
  renderNotifications,
  renderUsers,
  requireAuth,
  requireWriteScope,
  resolveUser,
  mePayload,
} from "./shared.ts";

/** `i` and user lookups. */
export const userRoutes = new Hono<AppEnv>();

userRoutes.post("/i", async (c) => {
  const params = await readParams(c);
  const session = await authenticateMisskey(c, params);
  if (session == null) {
    return misskeyError(
      c,
      "AUTHENTICATION_REQUIRED",
      "Authentication required.",
      401,
    );
  }
  return c.json(await iPayload(c, session));
});

userRoutes.post("/username/available", async (c) => {
  const params = await readParams(c);
  const parsed = validate(usernameSchema, params.username);
  if (!parsed.ok) return c.json({ available: false });
  const user = await findUserByUsername(c.env.DB, parsed.value);
  return c.json({ available: user == null });
});

userRoutes.post("/users/show", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const params = await readParams(c);
  if (parseUserRef(params) == null) {
    return misskeyError(c, "INVALID_PARAM", "userId or username is required.");
  }

  const viewer = await optionalActor(c, params);
  let user = await resolveUser(c.env.DB, origin, params);

  // Remote account lookup is a federation fetch, so require a signed-in
  // viewer; unauthenticated callers can still read actors already stored.
  const ref = parseUserRef(params);
  if (
    user == null &&
    viewer != null &&
    ref != null &&
    "username" in ref &&
    ref.host != null
  ) {
    const { resolveRemoteActorByAcct } = await import("../../ap/resolve.ts");
    const actor = await resolveRemoteActorByAcct(
      c.env,
      origin,
      ref.username,
      ref.host,
    );
    if (actor != null) {
      user = serializeUser(
        actor,
        await loadMisskeyCounts(c.env.DB, actor.id),
        null,
        await loadActorEmojis(c.env.DB, actor),
      );
    }
  }

  if (user == null)
    return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
  if (viewer == null) return c.json(user);

  const relation = await loadRelationship(
    c.env.DB,
    viewer.actor.user_id ?? "",
    viewer.actor.id,
    user.id,
  );
  return c.json({
    ...user,
    ...(relation == null
      ? presentRelation({
          following: false,
          followedBy: false,
          blocking: false,
          muting: false,
        })
      : presentRelation(relation)),
  });
});

userRoutes.post(
  "/users/achievements",
  misskeyJson(userIdBodySchema),
  async (c) => {
    const actor = await findActorById(c.env.DB, c.req.valid("json").userId);
    if (actor == null) {
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    }
    if (actor.user_id == null) return c.json([]);
    const achievements = await listAchievements(c.env.DB, actor.user_id);
    return c.json(presentAchievements(achievements));
  },
);

userRoutes.post("/users/notes", misskeyJson(userIdBodySchema), async (c) => {
  const params = await readParams(c);
  const input = c.req.valid("json");

  let actor = await findActorById(c.env.DB, input.userId);
  if (actor == null) {
    const user = await findUserById(c.env.DB, input.userId);
    if (user == null) {
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    }
    actor = await ensureLocalActor(
      c.env.DB,
      user,
      resolveOrigin(c.env, c.req.raw),
    );
  }

  const viewer = await optionalActorId(c, params);
  const isOwner = viewer === actor.id;
  const isFollower =
    viewer != null &&
    (await findFollowBetween(c.env.DB, viewer, actor.id))?.state === "accepted";
  const visibilities = isOwner
    ? ["public", "unlisted", "followers", "direct"]
    : isFollower
      ? ["public", "unlisted", "followers"]
      : ["public", "unlisted"];
  const pagination = parsePagination(params);
  const [posts, announces] = await Promise.all([
    listPostsByActor(c.env.DB, actor.id, {
      ...pagination,
      visibilities,
    }),
    listAnnouncesByActors(c.env.DB, [actor.id], pagination),
  ]);
  const notes = await renderNotes(c, posts, viewer);
  const targetIds = [...new Set(announces.map((announce) => announce.post_id))];
  const targetById = await findPostsByIds(c.env.DB, targetIds);
  const targets = targetIds.flatMap((id) => {
    const target = targetById.get(id);
    return target == null ? [] : [target];
  });
  const visible = await filterVisiblePosts(c.env.DB, targets, viewer);
  const originalById = new Map(
    (await renderNotes(c, visible, viewer)).map((note) => [
      String(note.id),
      note,
    ]),
  );
  const renotes = announces.flatMap((announce) => {
    const original = originalById.get(announce.post_id);
    return original == null
      ? []
      : [presentRenoteNote(announce, original, actor)];
  });
  return c.json(
    [...notes, ...renotes.filter((note) => note != null)]
      .sort((a, b) =>
        String((a as { id: string }).id) < String((b as { id: string }).id)
          ? 1
          : -1,
      )
      .slice(0, pagination.limit),
  );
});

async function iPayload(
  c: Context<AppEnv>,
  session: AuthSession,
  profile = session.user,
) {
  return await mePayload(c, profile, profile.memo, session.actor);
}

userRoutes.post("/i/update", misskeyJson(iUpdateSchema), async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;

  const input = c.req.valid("json");
  const now = new Date().toISOString();

  const update: import("../../db/tables/users.ts").UserProfileUpdate = { now };
  if (input.name !== undefined) update.displayName = input.name;
  if (input.description !== undefined) update.bio = input.description;
  if (input.location !== undefined) update.location = input.location;
  if (input.birthday !== undefined) update.birthday = input.birthday;
  if (input.lang !== undefined) update.lang = input.lang;
  if (input.fields !== undefined) update.fields = input.fields;
  if (input.isBot !== undefined) update.isBot = input.isBot;
  if (input.isCat !== undefined) update.isCat = input.isCat;
  if (input.isLocked !== undefined) update.isLocked = input.isLocked;
  if (input.noCrawle !== undefined) update.noCrawle = input.noCrawle;
  if (input.preventAiLearning !== undefined) {
    update.preventAiLearning = input.preventAiLearning;
  }
  if (input.isExplorable !== undefined) {
    update.isExplorable = input.isExplorable;
  }
  if (input.hideOnlineStatus !== undefined) {
    update.hideOnlineStatus = input.hideOnlineStatus;
  }
  if (input.memo !== undefined) update.memo = input.memo;
  if (input.followedMessage !== undefined) {
    update.followedMessage = input.followedMessage;
  }
  if (input.notificationRecieveConfig !== undefined) {
    update.notificationRecieveConfig = input.notificationRecieveConfig;
  }

  let iconUrl: string | null | undefined;
  if (input.avatarId !== undefined) {
    if (input.avatarId == null) {
      iconUrl = null;
      update.avatarFileId = null;
    } else {
      const file = await findFileById(c.env.DB, input.avatarId);
      if (file == null || file.user_id !== session.user.id) {
        return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
      }
      iconUrl = file.url;
      update.avatarFileId = file.id;
    }
  }
  let imageUrl: string | null | undefined;
  if (input.bannerId !== undefined) {
    if (input.bannerId == null) {
      imageUrl = null;
      update.bannerFileId = null;
    } else {
      const file = await findFileById(c.env.DB, input.bannerId);
      if (file == null || file.user_id !== session.user.id) {
        return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
      }
      imageUrl = file.url;
      update.bannerFileId = file.id;
    }
  }

  await updateUserProfile(c.env.DB, session.user.id, update);
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  await updateActorProfile(c.env.DB, actor.id, {
    name: input.name,
    summary: input.description,
    iconUrl,
    imageUrl,
    now,
  });
  const updated = await findUserById(c.env.DB, session.user.id);
  return c.json(await mePayload(c, updated ?? session.user));
});

async function notificationRows(
  c: Context<AppEnv>,
  input: import("valibot").InferOutput<typeof notificationsQuerySchema>,
): Promise<
  | { ok: false; response: Response }
  | {
      ok: true;
      rows: import("../../db/tables/notifications.ts").NotificationRecord[];
    }
> {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return { ok: false, response: session };

  const pagination = parsePagination(params);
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
  return { ok: true, rows };
}

userRoutes.post(
  "/i/notifications",
  misskeyJson(notificationsQuerySchema),
  async (c) => {
    const result = await notificationRows(c, c.req.valid("json"));
    if (!result.ok) return result.response;
    return c.json(await renderNotifications(c, result.rows, null));
  },
);

userRoutes.post(
  "/i/notifications-grouped",
  misskeyJson(notificationsQuerySchema),
  async (c) => {
    const result = await notificationRows(c, c.req.valid("json"));
    if (!result.ok) return result.response;
    return c.json(await renderGroupedNotifications(c, result.rows, null));
  },
);

/**
 * `/pinned-users`. Instance-level pinned users are not configurable yet, so
 * the oldest local accounts (the operator first) stand in. TODO: replace with
 * an instance setting once admin configuration exists.
 */
async function pinnedUsers(c: Context<AppEnv>) {
  const origin = resolveOrigin(c.env, c.req.raw);
  const users = await listUsers(c.env.DB);
  const actors = [];
  for (const user of users.slice(0, 10)) {
    actors.push(await ensureLocalActor(c.env.DB, user, origin));
  }
  return c.json(
    await renderUsers(
      c,
      actors.map((actor) => actor.id),
    ),
  );
}

userRoutes.post("/pinned-users", pinnedUsers);
userRoutes.get("/pinned-users", pinnedUsers);

userRoutes.post("/i/favorites", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  const ids = await listFavouritePosts(
    c.env.DB,
    actor.id,
    parsePagination(params),
  );
  const byId = await findPostsByIds(c.env.DB, ids);
  const posts = ids.flatMap((id) => {
    const post = byId.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  return c.json(await renderNotes(c, posts, actor.id));
});

userRoutes.post("/users", async (c) => {
  const params = await readParams(c);
  const offset = numberValue(params, "offset") ?? 0;
  const { limit } = parsePagination(params);
  const users = await listUsers(c.env.DB);
  const page = users.slice(offset, offset + limit).map((user) => user.id);
  return c.json(await renderUsers(c, page));
});

userRoutes.post("/users/followers", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const userId = await targetUserId(c, params, origin);
  if (userId instanceof Response) return userId;
  const ids = await listFollowerActors(c.env.DB, userId, 500);
  return c.json(
    await renderUsers(c, ids.slice(0, parsePagination(params).limit)),
  );
});

userRoutes.post("/users/following", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const userId = await targetUserId(c, params, origin);
  if (userId instanceof Response) return userId;
  const ids = await listFollowingActors(c.env.DB, userId, 500);
  return c.json(
    await renderUsers(c, ids.slice(0, parsePagination(params).limit)),
  );
});

userRoutes.post("/users/relation", misskeyJson(userIdBodySchema), async (c) => {
  const params = await readParams(c);
  const targetId = c.req.valid("json").userId;

  const session = await authenticateMisskey(c, params);
  if (session == null) {
    return c.json(
      presentRelation({
        following: false,
        followedBy: false,
        blocking: false,
        muting: false,
      }),
    );
  }

  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  const view = await loadRelationship(
    c.env.DB,
    session.user.id,
    actor.id,
    targetId,
  );
  if (view == null) {
    return c.json(
      presentRelation({
        following: false,
        followedBy: false,
        blocking: false,
        muting: false,
      }),
    );
  }
  return c.json(presentRelation(view));
});

userRoutes.post("/users/reactions", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const user = await resolveUser(c.env.DB, origin, params);
  if (user == null)
    return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);

  const pagination = parsePagination(params);
  const ids = await listReactedPostIds(c.env.DB, user.id, pagination);
  const byId = await findPostsByIds(c.env.DB, ids);
  const posts = ids.flatMap((id) => {
    const post = byId.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  return c.json(await renderNotes(c, posts, user.id));
});

/** `userId`/`username` from the body, or the authenticated user. */
async function targetUserId(
  c: Context<AppEnv>,
  params: ReturnType<typeof Object>,
  origin: string,
): Promise<string | Response> {
  if (parseUserRef(params as Record<string, unknown>) != null) {
    const user = await resolveUser(
      c.env.DB,
      origin,
      params as Record<string, unknown>,
    );
    if (user == null)
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    return user.id;
  }
  const session = await authenticateMisskey(
    c,
    params as Record<string, unknown>,
  );
  if (session == null) {
    return misskeyError(
      c,
      "AUTHENTICATION_REQUIRED",
      "Authentication required.",
      401,
    );
  }
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  return actor.id;
}
