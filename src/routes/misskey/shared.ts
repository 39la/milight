import { loadMisskeyCounts } from "../../domain/accounts.ts";
import type { Params } from "../../api/misskey/params.ts";
import { parseUserRef } from "../../api/misskey/params.ts";
import {
  serializeUser,
  type MisskeyUser,
} from "../../api/misskey/serializers.ts";
import {
  countKnownDomains,
  findActorByHandle,
  findActorById,
  findLocalActorByUsername,
} from "../../db/actors.ts";
import {
  countLocalPosts,
  countPublicPosts,
  countReplies,
  type PostRecord,
} from "../../db/posts.ts";
import { countAnnounces } from "../../db/reactions.ts";
import { countReactions } from "../../db/emoji-reactions.ts";
import type { ActorRecord } from "../../db/actors.ts";
import type { UserRecord } from "../../db/users.ts";
import { misskeyError } from "../../api/misskey/errors.ts";
import { authenticateMisskey, type AuthSession } from "../../lib/auth.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import {
  countUsers,
  findUserById,
  findUserByUsername,
} from "../../db/users.ts";
import { ensureLocalActor } from "../../domain/actors.ts";

/** Shared Misskey helpers: actor resolution and instance stats. */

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

export async function resolveUser(
  db: D1Database,
  origin: string,
  params: Params,
): Promise<MisskeyUser | null> {
  const ref = parseUserRef(params);
  if (ref == null) return null;

  const actor =
    "userId" in ref
      ? await resolveActorById(db, origin, ref.userId)
      : await resolveActorByUsername(db, origin, ref.username, ref.host);

  if (actor == null) return null;

  const counts = await loadMisskeyCounts(db, actor.id);
  const profile =
    actor.user_id == null ? null : await findUserById(db, actor.user_id);
  return serializeUser(actor, counts, profile);
}

export async function loadStats(db: D1Database) {
  const [users, notes, localNotes, domains, reactions, replies, renotes] =
    await Promise.all([
      countUsers(db),
      countPublicPosts(db),
      countLocalPosts(db),
      countKnownDomains(db),
      countReactions(db),
      countReplies(db),
      countAnnounces(db),
    ]);
  return { users, notes, localNotes, domains, reactions, replies, renotes };
}

import type { NotificationRecord } from "../../db/notifications.ts";
import {
  presentNotes,
  presentGroupedNotifications,
  presentNotifications,
  presentUser,
} from "../../api/misskey/present.ts";
import {
  loadMisskeyUserViews,
  loadNotificationViews,
  loadPostViews,
} from "../../domain/views.ts";

/**
 * Read-model + serializer helpers for the Misskey facade. The loaders live in
 * `domain/views.ts`; the shapes live in `api/misskey/present.ts`.
 */
export async function renderNotes(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  posts: PostRecord[],
  viewerActorId: string | null = null,
): Promise<Record<string, unknown>[]> {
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
): Promise<Record<string, unknown> | null> {
  const [note] = await renderNotes(c, [post], viewerActorId);
  return note ?? null;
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
): Promise<Record<string, unknown>[]> {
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
): Promise<Record<string, unknown>[]> {
  const views = await loadNotificationViews(c.env.DB, rows, {
    userId: null,
    actorId: viewerActorId,
  });
  return presentGroupedNotifications(views);
}

/** Resolves the authenticated user, or returns a Misskey-shaped 401. */
export async function requireAuth(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  params: Params,
): Promise<AuthSession | Response> {
  const session = await authenticateMisskey(c, params);
  if (session == null) {
    return misskeyError(
      c,
      "AUTHENTICATION_REQUIRED",
      "Authentication required.",
      401,
    );
  }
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
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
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
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  return { actor, origin };
}

/** Misskey write permission: `write` or any `write:*` scope. */
export function requireWriteScope(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  session: AuthSession,
): Response | null {
  const allowed = session.scope.some(
    (scope) => scope === "write" || scope.startsWith("write:"),
  );
  if (allowed) return null;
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
