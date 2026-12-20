import {
  EMPTY_MISSKEY_COUNTS,
  loadMisskeyCounts,
} from "../../domain/accounts.ts";
import type { Params } from "../../api/misskey/params.ts";
import { parseUserRef } from "../../api/misskey/params.ts";
import { presentMe } from "../../api/misskey/present.ts";
import {
  serializeUser,
  type MisskeyMe,
  type MisskeyNote,
  type MisskeyNotification,
  type MisskeyUser,
} from "../../api/misskey/serializers.ts";
import {
  findActorByHandle,
  findActorById,
  findActorsByIds,
  findLocalActorByUsername,
} from "../../db/tables/actors.ts";
import type { PostRecord } from "../../db/tables/posts.ts";
import { loadInstanceStatsCached } from "../../db/read-models/instance-stats.ts";
import { loadMeSummary } from "../../db/read-models/me.ts";
import { loadPublicAccountStatsAndProfile } from "../../db/read-models/account-page.ts";
import type { ActorRecord } from "../../db/tables/actors.ts";
import type { UserRecord } from "../../db/tables/users.ts";
import { misskeyError } from "../../api/misskey/errors.ts";
import {
  authenticateMisskey,
  authorizationBearer,
  type AuthSession,
} from "../../lib/token-auth.ts";
import { allowsWrite } from "../../lib/scopes.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import { findUserById, findUserByUsername } from "../../db/tables/users.ts";
import { ensureLocalActor } from "../../domain/actors.ts";

/** Shared Misskey helpers: actor resolution and instance stats. */

/**
 * Builds the `/api/i` payload for a local user.
 *
 * Split out from `/api/i` so other routes can return a MeDetailed payload
 * without a fake authenticated session.
 */
export async function mePayload(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  user: UserRecord,
  memo: string | null = null,
  knownActor?: ActorRecord | null,
  options: { fresh?: boolean } = {},
): Promise<MisskeyMe> {
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = knownActor ?? (await ensureLocalActor(c.env.DB, user, origin));
  const summary = options.fresh
    ? null
    : await loadMeSummary(c.env.DB, user, actor.id);
  const counts = summary?.counts ?? EMPTY_MISSKEY_COUNTS;
  const extras = summary?.extras ?? {
    achievements: [],
    credentials: [],
    loggedInDays: Math.max(1, user.logged_in_dates.length),
    unreadNotificationsCount: 0,
    hasPendingReceivedFollowRequest: false,
  };
  const { achievements, credentials } = extras;
  const loggedInDays = Math.max(1, extras.loggedInDays);
  const actorEmojis = await loadActorEmojis(c.env.DB, actor);
  return presentMe(
    serializeUser(actor, counts, user, actorEmojis),
    user.is_admin === 1,
    achievements,
    memo,
    user,
    credentials,
    loggedInDays,
    {
      unreadNotificationsCount: extras.unreadNotificationsCount,
      hasPendingReceivedFollowRequest: extras.hasPendingReceivedFollowRequest,
    },
  );
}

export async function resolveActorById(
  db: D1Database,
  origin: string,
  userId: string,
) {
  const actor = await findActorById(db, userId);
  if (actor != null) return actor;

  const user = await findUserById(db, userId);
  if (user == null) return null;

  return ensureLocalActor(db, user, origin);
}

export async function resolveActorByUsername(
  db: D1Database,
  origin: string,
  username: string,
  host: string | null,
) {
  const localHost = new URL(origin).host;
  const isLocal = host == null || host === localHost;

  if (!isLocal) {
    return findActorByHandle(db, username, host);
  }

  const actor = await findLocalActorByUsername(db, username);
  if (actor != null) return actor;

  const user = await findUserByUsername(db, username);
  if (user == null) return null;

  return ensureLocalActor(db, user, origin);
}

export interface ResolvedUser {
  user: MisskeyUser;
  actor: ActorRecord;
  profile: UserRecord | null;
}

/**
 * Resolves a user reference and keeps the actor/profile rows around.
 *
 * Routes that need the raw `UserRecord` (visibility masking, followed-message,
 * relationship loading) should use this instead of calling `resolveUser` and
 * querying the same user or actor again.
 */
export async function resolveUserWithActor(
  db: D1Database,
  origin: string,
  params: Params,
): Promise<ResolvedUser | null> {
  const ref = parseUserRef(params);
  if (ref == null) return null;

  const actor =
    "userId" in ref
      ? await resolveActorById(db, origin, ref.userId)
      : await resolveActorByUsername(db, origin, ref.username, ref.host);

  if (actor == null) return null;

  const snapshot = await loadPublicAccountStatsAndProfile(
    db,
    actor.id,
    actor.user_id,
  );
  return {
    user: serializeUser(
      actor,
      {
        followers: snapshot.followers,
        following: snapshot.following,
        notes: snapshot.statuses,
      },
      snapshot.profile,
      await loadActorEmojis(db, actor),
    ),
    actor,
    profile: snapshot.profile,
  };
}

export async function resolveUser(
  db: D1Database,
  origin: string,
  params: Params,
): Promise<MisskeyUser | null> {
  return (await resolveUserWithActor(db, origin, params))?.user ?? null;
}

export async function loadStats(db: D1Database) {
  return await loadInstanceStatsCached(db);
}

import type { NotificationRecord } from "../../db/tables/notifications.ts";
import type { AnnounceWithPost } from "../../db/tables/announces.ts";
import { findPostsByIds } from "../../db/tables/posts.ts";
import {
  presentNotes,
  presentGroupedNotifications,
  presentNotifications,
  presentRenoteNote,
  presentUser,
} from "../../api/misskey/present.ts";
import {
  loadActorEmojis,
  loadMisskeyUserViews,
  loadNotificationViews,
  loadPostViews,
} from "../../domain/views.ts";
import { filterVisiblePosts } from "../../domain/visibility.ts";

/**
 * Read-model + serializer helpers for the Misskey facade. The loaders live in
 * `domain/views.ts`; the shapes live in `api/misskey/present.ts`.
 */
export async function renderNotes(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  posts: PostRecord[],
  viewerActorId: string | null = null,
): Promise<MisskeyNote[]> {
  const views = await loadPostViews(c.env.DB, posts, {
    userId: null,
    actorId: viewerActorId,
  });
  return presentNotes(views);
}

export async function renderNote(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  post: PostRecord,
  viewerActorId: string | null = null,
): Promise<MisskeyNote | null> {
  const [note] = await renderNotes(c, [post], viewerActorId);
  return note ?? null;
}

/**
 * Renders notes and pure renotes as one newest-first page. Boosts are merged
 * by their own ULID, and the target note is filtered by the viewer's
 * visibility so a boost cannot leak a followers-only note.
 */
export async function renderTimeline(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  posts: PostRecord[],
  announces: AnnounceWithPost[],
  viewerActorId: string | null,
  limit: number,
  ascending = false,
): Promise<MisskeyNote[]> {
  if (announces.length === 0) {
    return (await renderNotes(c, posts, viewerActorId)).slice(0, limit);
  }

  const targetIds = [...new Set(announces.map((announce) => announce.post_id))];
  const targetById = await findPostsByIds(c.env.DB, targetIds);
  const visible = await filterVisiblePosts(
    c.env.DB,
    [...targetById.values()],
    viewerActorId,
  );

  // Render timeline posts and renote targets in one relations batch.
  const allPosts = [
    ...new Map(
      [...posts, ...visible].map((post) => [post.id, post] as const),
    ).values(),
  ];
  const rendered = await renderNotes(c, allPosts, viewerActorId);
  const viewById = new Map<string, MisskeyNote>(
    rendered.map((note) => [String(note.id), note] as const),
  );
  const notes: MisskeyNote[] = [];
  for (const post of posts) {
    const note = viewById.get(post.id);
    if (note != null) notes.push(note);
  }
  const originals = new Map<string, MisskeyNote>(
    visible.flatMap((post) => {
      const note = viewById.get(post.id);
      return note == null ? [] : [[post.id, note] as const];
    }),
  );
  const actors = await findActorsByIds(c.env.DB, [
    ...new Set(announces.map((announce) => announce.actor_id)),
  ]);
  const actorById = new Map(actors.map((actor) => [actor.id, actor]));

  const renotes: MisskeyNote[] = [];
  for (const announce of announces) {
    const actor = actorById.get(announce.actor_id);
    const original = originals.get(announce.post_id);
    if (actor == null || original == null) continue;
    renotes.push(presentRenoteNote(announce, original, actor));
  }

  return [...notes, ...renotes]
    .sort((a, b) =>
      ascending
        ? String(a.id).localeCompare(String(b.id))
        : String(b.id).localeCompare(String(a.id)),
    )
    .slice(0, limit);
}

export async function renderUsers(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  actorIds: string[],
): Promise<MisskeyUser[]> {
  const views = await loadMisskeyUserViews(c.env.DB, actorIds);
  return views.map((view) => presentUser(view));
}

export async function renderNotifications(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  rows: NotificationRecord[],
  viewerActorId: string | null,
): Promise<MisskeyNotification[]> {
  const views = await loadNotificationViews(c.env.DB, rows, {
    userId: null,
    actorId: viewerActorId,
  });
  return presentNotifications(views);
}

/** `i/notifications-grouped`: same rows, adjacent groups collapsed. */
export async function renderGroupedNotifications(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  rows: NotificationRecord[],
  viewerActorId: string | null,
): Promise<MisskeyNotification[]> {
  const views = await loadNotificationViews(c.env.DB, rows, {
    userId: null,
    actorId: viewerActorId,
  });
  return presentGroupedNotifications(views);
}

/**
 * Misskey distinguishes "no credential supplied" from "credential rejected".
 * The official client opens the token-revoked dialog only for the latter.
 */
export function credentialError(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  params: Params,
): Response {
  const supplied =
    (typeof params.i === "string" && params.i.trim() !== "") ||
    authorizationBearer(c.req.raw) != null;
  c.header("WWW-Authenticate", 'Bearer realm="Misskey", error="invalid_token"');
  return supplied
    ? misskeyError(
        c,
        "AUTHENTICATION_FAILED",
        "Authentication failed. Please ensure your token is correct.",
        401,
      )
    : misskeyError(c, "CREDENTIAL_REQUIRED", "Credential required.", 401);
}

/** Resolves the authenticated user, or returns a Misskey-shaped 401. */
export async function requireAuth(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  params: Params,
): Promise<AuthSession | Response> {
  const session = await authenticateMisskey(c, params);
  if (session == null) return credentialError(c, params);
  return session;
}

/** Actor id for read endpoints that can optionally personalize notes. */
export async function optionalActorId(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  params: Params,
): Promise<string | null> {
  const viewer = await optionalActor(c, params);
  return viewer?.actor.id ?? null;
}

/** Authenticated user plus their actor and canonical origin. */
export interface ActorSession {
  session: AuthSession;
  user: UserRecord;
  actor: ActorRecord;
  origin: string;
}

export async function requireActorSession(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  params: Params,
): Promise<ActorSession | Response> {
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor =
    session.actor ?? (await ensureLocalActor(c.env.DB, session.user, origin));
  return { session, user: session.user, actor, origin };
}

/** Actor for read endpoints; null when the request has no valid token. */
export async function optionalActor(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  params: Params,
): Promise<{ actor: ActorRecord; origin: string } | null> {
  const session = await authenticateMisskey(c, params);
  if (session == null) return null;
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor =
    session.actor ?? (await ensureLocalActor(c.env.DB, session.user, origin));
  return { actor, origin };
}

/** Misskey write permission: `write` or any `write:*` scope. */
export function requireWriteScope(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  session: AuthSession,
): Response | null {
  if (allowsWrite(session.scope)) return null;
  return misskeyError(c, "PERMISSION_DENIED", "Permission denied.", 403);
}

/** Authenticated session that is also allowed to write. */
export async function requireWriteAuth(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  params: Params,
): Promise<ActorSession | Response> {
  const auth = await requireActorSession(c, params);
  if (auth instanceof Response) return auth;
  const denied = requireWriteScope(c, auth.session);
  return denied ?? auth;
}
