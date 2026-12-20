import { Hono } from "hono";
import type { Context } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { notificationTypesForClient } from "../../api/misskey/notifications.ts";
import {
  iUpdateSchema,
  notificationsQuerySchema,
  userIdBodySchema,
  userNotesSchema,
  userMemoSchema,
  userRelationSchema,
  usersListSchema,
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
import {
  findActorById,
  findActorsByIds,
  listDirectoryActors,
  updateActorProfile,
  type ActorRecord,
} from "../../db/tables/actors.ts";
import { loadMisskeyCounts } from "../../domain/accounts.ts";
import {
  serializeUser,
  type MisskeyUser,
} from "../../api/misskey/serializers.ts";
import { listAchievements } from "../../db/tables/achievements.ts";
import {
  findFollowBetween,
  listFollowerFollows,
  listFollowingFollows,
} from "../../db/tables/follows.ts";
import {
  listNotifications,
  listNotificationsAndMarkRead,
} from "../../db/tables/notifications.ts";
import { listPostsByActor } from "../../db/tables/posts.ts";
import { filterVisiblePosts } from "../../domain/visibility.ts";
import { listAnnouncesByActors } from "../../db/tables/announces.ts";
import { listFavouritesByActor } from "../../db/tables/favourites.ts";
import { findPostsByIds } from "../../db/tables/posts.ts";
import { listReactionsByActor } from "../../db/tables/emoji-reactions.ts";
import {
  findUserById,
  findUserByUsername,
  findUserMemo,
  findUserMemos,
  findUsersByIds,
  removeUserMemo,
  setUserMemo,
  updateUserProfile,
  type UserRecord,
} from "../../db/tables/users.ts";
import { findFileById } from "../../db/tables/files.ts";
import { ensureLocalActor } from "../../domain/actors.ts";
import { sendActorUpdate } from "../../ap/outbound.ts";
import { authenticateMisskey, type AuthSession } from "../../lib/token-auth.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import { requestBackground } from "../../lib/background.ts";
import type { AppEnv } from "../../types.ts";
import {
  presentAchievements,
  presentFollowing,
  presentRelation,
  presentRenoteNote,
} from "../../api/misskey/present.ts";
import {
  loadActorEmojiMaps,
  loadActorEmojis,
  loadRelationship,
  loadRelationshipsForActors,
} from "../../domain/views.ts";
import { loadAccountStatsForActors } from "../../db/read-models/account-page.ts";
import {
  credentialError,
  optionalActor,
  optionalActorId,
  renderGroupedNotifications,
  renderNotes,
  renderNotifications,
  renderUsers,
  requireAuth,
  requireWriteScope,
  resolveActorById,
  resolveUser,
  resolveUserWithActor,
  mePayload,
} from "./shared.ts";

/** `i` and user lookups. */
export const userRoutes = new Hono<AppEnv>();

userRoutes.post("/i", async (c) => {
  const params = await readParams(c);
  const session = await authenticateMisskey(c, params);
  if (session == null) {
    return credentialError(c, params);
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

function maskProfileCounts(
  user: MisskeyUser,
  profile: UserRecord,
  viewerUserId: string | null,
  following: boolean,
): MisskeyUser {
  if (viewerUserId === profile.id) return user;
  if (profile.followers_visibility === "private") user.followersCount = 0;
  if (profile.followers_visibility === "followers" && !following) {
    user.followersCount = 0;
  }
  if (profile.following_visibility === "private") user.followingCount = 0;
  if (profile.following_visibility === "followers" && !following) {
    user.followingCount = 0;
  }
  return user;
}

userRoutes.post("/users/show", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const params = await readParams(c);

  // Misskey's bulk form: `userIds` returns UserDetailed[] in request order.
  // Resolve actors first, then load stats, profiles, emojis, relations, and
  // memos in bulk instead of issuing the whole set per requested user.
  if (Array.isArray(params.userIds)) {
    const viewer = await optionalActor(c, params);
    const requestedIds: string[] = [];
    const seen = new Set<string>();
    for (const id of params.userIds) {
      if (typeof id !== "string" || seen.has(id)) continue;
      seen.add(id);
      requestedIds.push(id);
    }
    if (requestedIds.length === 0) return c.json([]);

    const existingActors = new Map(
      (await findActorsByIds(c.env.DB, requestedIds)).map((actor) => [
        actor.id,
        actor,
      ]),
    );
    const resolvedActors: ActorRecord[] = [];
    for (const id of requestedIds) {
      const actor =
        existingActors.get(id) ??
        (await resolveActorById(c.env.DB, origin, id));
      if (actor != null) resolvedActors.push(actor);
    }
    if (resolvedActors.length === 0) return c.json([]);

    const actorIds = [...new Set(resolvedActors.map((actor) => actor.id))];
    const userIds = [
      ...new Set(
        resolvedActors.flatMap((actor) =>
          actor.user_id == null ? [] : [actor.user_id],
        ),
      ),
    ];
    const [stats, profiles, emojiMaps, relations, memos] = await Promise.all([
      loadAccountStatsForActors(c.env.DB, actorIds, {
        publicOnly: true,
        includeLatest: false,
      }),
      findUsersByIds(c.env.DB, userIds),
      loadActorEmojiMaps(c.env.DB, resolvedActors),
      viewer == null
        ? Promise.resolve(new Map())
        : loadRelationshipsForActors(
            c.env.DB,
            viewer.actor.user_id ?? "",
            viewer.actor.id,
            resolvedActors,
          ),
      viewer == null
        ? Promise.resolve(new Map<string, string>())
        : findUserMemos(c.env.DB, viewer.actor.user_id ?? "", actorIds),
    ]);
    const profileByUserId = new Map(
      profiles
        .filter((profile) => profile.is_suspended === 0)
        .map((profile) => [profile.id, profile]),
    );
    const result: unknown[] = [];
    for (const actor of resolvedActors) {
      const profile =
        actor.user_id == null
          ? null
          : (profileByUserId.get(actor.user_id) ?? null);
      if (profile?.is_suspended === 1 && viewer?.actor.user_id !== profile.id) {
        continue;
      }
      const account = stats.get(actor.id);
      const user = serializeUser(
        actor,
        {
          followers: account?.followers ?? 0,
          following: account?.following ?? 0,
          notes: account?.statuses ?? 0,
        },
        profile,
        emojiMaps.get(actor.id) ?? {},
      );
      const relation =
        viewer == null ? null : (relations.get(actor.id) ?? null);
      if (profile != null) {
        maskProfileCounts(
          user,
          profile,
          viewer?.actor.user_id ?? null,
          relation?.following === true,
        );
      }
      if (viewer == null) {
        result.push(user);
        continue;
      }
      const memo = memos.get(actor.id) ?? null;
      if (memo != null) user.memo = memo;
      if (relation != null) {
        (user as { notify?: string | null; withReplies?: boolean }).notify =
          relation.notify;
        (user as { withReplies?: boolean }).withReplies = relation.withReplies;
      }
      result.push({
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
    }
    return c.json(result);
  }

  if (parseUserRef(params) == null) {
    return misskeyError(c, "INVALID_PARAM", "userId or username is required.");
  }

  const viewer = await optionalActor(c, params);
  const resolved = await resolveUserWithActor(c.env.DB, origin, params);
  let user = resolved?.user ?? null;
  let actor = resolved?.actor ?? null;
  let targetProfile = resolved?.profile ?? null;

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
    const remoteActor = await resolveRemoteActorByAcct(
      c.env,
      origin,
      ref.username,
      ref.host,
    );
    if (remoteActor != null) {
      actor = remoteActor;
      targetProfile = null;
      user = serializeUser(
        remoteActor,
        await loadMisskeyCounts(c.env.DB, remoteActor.id),
        null,
        await loadActorEmojis(c.env.DB, remoteActor),
      );
    }
  }

  if (user == null)
    return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);

  if (
    targetProfile?.is_suspended === 1 &&
    viewer?.actor.user_id !== targetProfile.id
  ) {
    return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
  }
  const relation =
    viewer == null || actor == null
      ? null
      : await loadRelationship(
          c.env.DB,
          viewer.actor.user_id ?? "",
          viewer.actor.id,
          user.id,
          actor,
        );
  if (targetProfile != null) {
    maskProfileCounts(
      user,
      targetProfile,
      viewer?.actor.user_id ?? null,
      relation?.following === true,
    );
    if (relation?.following === true) {
      (user as { followedMessage?: string | null }).followedMessage =
        targetProfile.followed_message;
    }
  }
  if (viewer == null) return c.json(user);
  const memo = await findUserMemo(
    c.env.DB,
    viewer.actor.user_id ?? "",
    user.id,
  );
  if (memo != null) user.memo = memo;
  if (relation != null) {
    (user as { notify?: string | null; withReplies?: boolean }).notify =
      relation.notify;
    (user as { withReplies?: boolean }).withReplies = relation.withReplies;
  }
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

userRoutes.post("/users/notes", misskeyJson(userNotesSchema), async (c) => {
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
      withReplies: input.withReplies === true,
      onlyWithFiles: input.withFiles === true,
    }),
    input.withRenotes === false
      ? Promise.resolve([])
      : listAnnouncesByActors(c.env.DB, [actor.id], pagination),
  ]);
  const targetIds = [...new Set(announces.map((announce) => announce.post_id))];
  const targetById = await findPostsByIds(c.env.DB, targetIds);
  const targets = targetIds.flatMap((id) => {
    const target = targetById.get(id);
    return target == null ? [] : [target];
  });
  const visible = await filterVisiblePosts(c.env.DB, targets, viewer);
  // Render the page's posts and the visible renote targets in one
  // loadPostViews batch instead of two separate relations round trips.
  const combined = [
    ...new Map(
      [...posts, ...visible].map((post) => [post.id, post] as const),
    ).values(),
  ];
  const renderedById = new Map(
    (await renderNotes(c, combined, viewer)).map((note) => [
      String(note.id),
      note,
    ]),
  );
  const notes = posts.flatMap((post) => {
    const note = renderedById.get(post.id);
    return note == null ? [] : [note];
  });
  const renotes = announces.flatMap((announce) => {
    const original = renderedById.get(announce.post_id);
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
  return await mePayload(c, profile, null, session.actor);
}

async function resolveAlsoKnownAs(
  c: Context<AppEnv>,
  values: readonly string[],
  selfActorId: string,
  origin: string,
): Promise<string[] | Response> {
  const localHost = new URL(origin).host.toLowerCase();
  const ids = new Set<string>();
  for (const value of values) {
    const text = value.replace(/^@/, "");
    const at = text.lastIndexOf("@");
    const username = at > 0 ? text.slice(0, at) : text;
    const host = at > 0 ? text.slice(at + 1).toLowerCase() : null;
    let actor: import("../../db/tables/actors.ts").ActorRecord | null = null;
    if (host == null || host === localHost) {
      const user = await findUserByUsername(c.env.DB, username);
      actor =
        user == null ? null : await ensureLocalActor(c.env.DB, user, origin);
    } else {
      const { resolveRemoteActorByAcct } = await import("../../ap/resolve.ts");
      actor = await resolveRemoteActorByAcct(c.env, origin, username, host);
    }
    if (actor == null) {
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    }
    if (actor.id === selfActorId) {
      return misskeyError(
        c,
        "FORBIDDEN_TO_SET_YOURSELF",
        "You cannot set yourself as your own alias.",
        400,
      );
    }
    ids.add(actor.id);
  }
  return [...ids].slice(0, 10);
}

userRoutes.post("/i/update", misskeyJson(iUpdateSchema), async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;

  const input = c.req.valid("json");
  const now = new Date().toISOString();
  const origin = resolveOrigin(c.env, c.req.raw);
  const selfActor = await ensureLocalActor(c.env.DB, session.user, origin);

  const update: import("../../db/tables/users.ts").UserProfileUpdate = { now };
  if (input.name !== undefined) update.displayName = input.name ?? "";
  if (input.description !== undefined) update.bio = input.description ?? "";
  if (input.location !== undefined) update.location = input.location ?? "";
  if (input.birthday !== undefined) update.birthday = input.birthday;
  if (input.lang !== undefined) update.lang = input.lang;
  if (input.fields !== undefined) {
    update.fields = input.fields.filter(
      (field) => field.name !== "" && field.value !== "",
    );
  }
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
  if (input.followingVisibility !== undefined) {
    update.followingVisibility = input.followingVisibility;
  }
  if (input.followersVisibility !== undefined) {
    update.followersVisibility = input.followersVisibility;
  }
  if (input.publicReactions !== undefined) {
    update.publicReactions = input.publicReactions;
  }
  if (
    input.avatarDecorations !== undefined &&
    input.avatarDecorations.length > 0
  ) {
    // TODO: avatar decorations are not modelled; only the role-gate error is
    // implemented and the DTO always returns [].
    return misskeyError(
      c,
      "RESTRICTED_BY_ROLE",
      "This feature is restricted by your role.",
      403,
    );
  }
  if (input.alsoKnownAs !== undefined) {
    const resolved = await resolveAlsoKnownAs(
      c,
      input.alsoKnownAs,
      selfActor.id,
      origin,
    );
    if (resolved instanceof Response) return resolved;
    update.alsoKnownAs = resolved;
  }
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
        return misskeyError(c, "NO_SUCH_AVATAR", "No such avatar file.", 400);
      }
      if (!file.type.startsWith("image/")) {
        return misskeyError(
          c,
          "AVATAR_NOT_AN_IMAGE",
          "The file specified as an avatar is not an image.",
          400,
        );
      }
      if (file.is_sensitive === 1) {
        return misskeyError(
          c,
          "AVATAR_IS_SENSITIVE",
          "The file specified as an avatar is marked as sensitive.",
          400,
        );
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
        return misskeyError(c, "NO_SUCH_BANNER", "No such banner file.", 400);
      }
      if (!file.type.startsWith("image/")) {
        return misskeyError(
          c,
          "BANNER_NOT_AN_IMAGE",
          "The file specified as a banner is not an image.",
          400,
        );
      }
      if (file.is_sensitive === 1) {
        return misskeyError(
          c,
          "BANNER_IS_SENSITIVE",
          "The file specified as a banner is marked as sensitive.",
          400,
        );
      }
      imageUrl = file.url;
      update.bannerFileId = file.id;
    }
  }

  await updateUserProfile(c.env.DB, session.user.id, update);
  const actor = selfActor;
  await updateActorProfile(c.env.DB, actor.id, {
    name: input.name ?? undefined,
    summary: input.description ?? undefined,
    iconUrl,
    imageUrl,
    now,
  });
  const updated = await findUserById(c.env.DB, session.user.id);
  const background = requestBackground(c);
  await background(
    () => sendActorUpdate(c.env, origin, updated ?? session.user, actor),
    "actor update delivery",
  );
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
      viewerActorId: string;
    }
> {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return { ok: false, response: session };

  // Visibility checks operate on actor ids, not user ids. Ensure the local
  // actor exists so notifications for followers-only/direct notes stay visible.
  const viewerActor =
    session.actor ??
    (await ensureLocalActor(
      c.env.DB,
      session.user,
      resolveOrigin(c.env, c.req.raw),
    ));
  const pagination = parsePagination(params);
  const includeProvided = params.includeTypes !== undefined;
  const includeTypes = notificationTypesForClient(input.includeTypes);
  if (includeProvided && includeTypes.length === 0) {
    return {
      ok: true,
      rows: [],
      viewerActorId: viewerActor.id,
    };
  }
  const options = {
    limit: pagination.limit,
    maxId: pagination.maxId,
    sinceId: pagination.sinceId,
    sinceDate: pagination.sinceDate,
    untilDate: pagination.untilDate,
    ...(includeProvided ? { types: includeTypes } : {}),
    excludeTypes: notificationTypesForClient(input.excludeTypes),
  };
  const rows =
    input.markAsRead === false
      ? await listNotifications(c.env.DB, session.user.id, options)
      : await listNotificationsAndMarkRead(
          c.env.DB,
          session.user.id,
          options,
          new Date().toISOString(),
        );
  return {
    ok: true,
    rows,
    viewerActorId: viewerActor.id,
  };
}

userRoutes.post(
  "/i/notifications",
  misskeyJson(notificationsQuerySchema),
  async (c) => {
    const result = await notificationRows(c, c.req.valid("json"));
    if (!result.ok) return result.response;
    return c.json(
      await renderNotifications(c, result.rows, result.viewerActorId),
    );
  },
);

userRoutes.post(
  "/i/notifications-grouped",
  misskeyJson(notificationsQuerySchema),
  async (c) => {
    const result = await notificationRows(c, c.req.valid("json"));
    if (!result.ok) return result.response;
    return c.json(
      await renderGroupedNotifications(c, result.rows, result.viewerActorId),
    );
  },
);

/**
 * `/pinned-users`. Instance-level pinned users require an admin setting, so
 * the list stays empty until one exists.
 */
async function pinnedUsers(c: Context<AppEnv>) {
  // Instance-level pinned users require an admin setting. Upstream returns an
  // empty list until one exists; returning arbitrary accounts is misleading.
  // TODO: this is a placeholder endpoint; remove it or implement pinning.
  return c.json([]);
}

userRoutes.post("/pinned-users", pinnedUsers);
userRoutes.get("/pinned-users", pinnedUsers);

userRoutes.post("/i/favorites", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  const rows = await listFavouritesByActor(
    c.env.DB,
    actor.id,
    parsePagination(params),
  );
  const byId = await findPostsByIds(
    c.env.DB,
    rows.map((row) => row.post_id),
  );
  const posts = rows.flatMap((row) => {
    const post = byId.get(row.post_id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  const notes = await renderNotes(c, posts, actor.id);
  const noteById = new Map(notes.map((note) => [String(note.id), note]));
  return c.json(
    rows.flatMap((row) => {
      const note = noteById.get(row.post_id);
      return note == null
        ? []
        : [
            {
              id: row.id,
              createdAt: row.created_at,
              noteId: row.post_id,
              note,
            },
          ];
    }),
  );
});

userRoutes.post("/users", misskeyJson(usersListSchema), async (c) => {
  const params = await readParams(c);
  const input = c.req.valid("json");
  const offset = Math.max(
    0,
    input.offset ?? numberValue(params, "offset") ?? 0,
  );
  const { limit } = parsePagination(params);
  const actors = await listDirectoryActors(c.env.DB, {
    origin: input.origin ?? "local",
    state: input.state ?? "all",
    ...(input.hostname === undefined ? {} : { hostname: input.hostname }),
  });

  const sort = input.sort;
  if (sort === "+follower" || sort === "-follower") {
    const counts = new Map<string, number>();
    for (const actor of actors) {
      counts.set(
        actor.id,
        (await loadMisskeyCounts(c.env.DB, actor.id)).followers,
      );
    }
    actors.sort((a, b) => {
      const diff = (counts.get(a.id) ?? 0) - (counts.get(b.id) ?? 0);
      return sort === "+follower" ? -diff : diff;
    });
  } else if (sort === "+createdAt") {
    actors.sort((a, b) => a.created_at.localeCompare(b.created_at));
  } else if (sort === "-createdAt") {
    actors.sort((a, b) => b.created_at.localeCompare(a.created_at));
  } else if (sort === "+updatedAt") {
    actors.sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  } else if (sort === "-updatedAt") {
    actors.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }

  return c.json(
    await renderUsers(
      c,
      actors.slice(offset, offset + limit).map((actor) => actor.id),
    ),
  );
});

async function canViewFollowList(
  c: Context<AppEnv>,
  targetActorId: string,
  viewerActorId: string | null,
  kind: "followers" | "following",
): Promise<boolean> {
  const target = await findActorById(c.env.DB, targetActorId);
  if (target?.user_id == null) return true;
  const profile = await findUserById(c.env.DB, target.user_id);
  if (profile == null) return true;
  const visibility =
    kind === "followers"
      ? profile.followers_visibility
      : profile.following_visibility;
  if (visibility === "public") return true;
  if (viewerActorId === targetActorId) return true;
  if (visibility === "private") return false;
  if (viewerActorId == null) return false;
  const follow = await findFollowBetween(
    c.env.DB,
    viewerActorId,
    targetActorId,
  );
  return follow?.state === "accepted";
}

userRoutes.post("/users/followers", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const userId = await targetUserId(c, params, origin);
  if (userId instanceof Response) return userId;
  const viewer = await optionalActorId(c, params);
  if (!(await canViewFollowList(c, userId, viewer, "followers"))) {
    return misskeyError(c, "FORBIDDEN", "Forbidden.", 403);
  }
  const pagination = parsePagination(params);
  const rows = await listFollowerFollows(c.env.DB, userId, {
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

userRoutes.post("/users/following", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const userId = await targetUserId(c, params, origin);
  if (userId instanceof Response) return userId;
  const viewer = await optionalActorId(c, params);
  if (!(await canViewFollowList(c, userId, viewer, "following"))) {
    return misskeyError(c, "FORBIDDEN", "Forbidden.", 403);
  }
  const pagination = parsePagination(params);
  const rows = await listFollowingFollows(c.env.DB, userId, {
    limit: pagination.limit,
    maxId: pagination.maxId,
    sinceId: pagination.sinceId,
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

userRoutes.post(
  "/users/update-memo",
  misskeyJson(userMemoSchema),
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
    const memo = c.req.valid("json").memo;
    if (memo == null || memo === "") {
      await removeUserMemo(c.env.DB, session.user.id, target.id);
    } else {
      await setUserMemo(c.env.DB, session.user.id, target.id, memo);
    }
    return c.body(null, 204);
  },
);

userRoutes.post(
  "/users/relation",
  misskeyJson(userRelationSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;

    const origin = resolveOrigin(c.env, c.req.raw);
    const viewer = await ensureLocalActor(c.env.DB, session.user, origin);
    const requested = c.req.valid("json").userId;
    const ids = Array.isArray(requested) ? requested : [requested];
    const result = [];
    for (const id of ids) {
      const target = await resolveActorById(c.env.DB, origin, id);
      if (target == null) continue;
      const view = await loadRelationship(
        c.env.DB,
        session.user.id,
        viewer.id,
        target.id,
      );
      result.push(
        view == null
          ? presentRelation({
              id: target.id,
              following: false,
              followedBy: false,
              blocking: false,
              muting: false,
            })
          : presentRelation({ ...view, id: target.id }),
      );
    }
    return c.json(result);
  },
);

userRoutes.post("/users/reactions", async (c) => {
  const params = await readParams(c);
  const origin = resolveOrigin(c.env, c.req.raw);
  const resolved = await resolveUserWithActor(c.env.DB, origin, params);
  if (resolved == null)
    return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
  const { user, actor: targetActor, profile } = resolved;

  const pagination = parsePagination(params);
  const viewer = await optionalActorId(c, params);
  if (profile?.public_reactions === 0 && viewer !== targetActor.id) {
    return misskeyError(
      c,
      "REACTIONS_NOT_PUBLIC",
      "Reactions of the user is not public.",
      403,
    );
  }
  const rows = await listReactionsByActor(c.env.DB, user.id, pagination);
  const posts = await findPostsByIds(
    c.env.DB,
    rows.map((row) => row.post_id),
  );
  const visible = await filterVisiblePosts(
    c.env.DB,
    [...posts.values()],
    viewer,
  );
  const visibleIds = new Set(visible.map((post) => post.id));
  const notes = await renderNotes(c, visible, viewer);
  const noteById = new Map(notes.map((note) => [String(note.id), note]));
  return c.json(
    rows.flatMap((row) => {
      if (!visibleIds.has(row.post_id)) return [];
      const note = noteById.get(row.post_id);
      return note == null
        ? []
        : [
            {
              id: row.id,
              createdAt: row.created_at,
              user,
              type: row.reaction,
              note,
            },
          ];
    }),
  );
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
    return credentialError(c, params);
  }
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  return actor.id;
}
