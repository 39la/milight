import type { Context } from "hono";

import { mastodonError } from "../../api/mastodon/errors.ts";
import { parsePagination } from "../../api/mastodon/params.ts";
import {
  presentAccount,
  presentAnnounce,
  presentStatus,
  presentStatuses,
} from "../../api/mastodon/present.ts";
import { findActorsByIds } from "../../db/tables/actors.ts";
import {
  ANONYMOUS,
  accountViewWithoutCounts,
  loadAccountView,
  loadAccountViews,
  loadPostView,
  loadPostViews,
  type ViewerRef,
} from "../../domain/views.ts";
import { canViewPost, filterVisiblePosts } from "../../domain/visibility.ts";
import {
  findActorById,
  findLocalActorByUsername,
  type ActorRecord,
} from "../../db/tables/actors.ts";
import {
  findPostById,
  findPostsByIds,
  type PostRecord,
} from "../../db/tables/posts.ts";
import { viewerStateForPosts } from "../../db/read-models/engagement.ts";
import { findUserByUsername, type UserRecord } from "../../db/tables/users.ts";
import { ensureLocalActor } from "../../domain/actors.ts";
import { authenticateRequest, type AuthSession } from "../../lib/auth.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";

/**
 * Helpers shared by the Mastodon sub-apps: authentication, pagination,
 * actor resolution, and error-free presentation of accounts.
 */

export function pageOptions(c: Context<AppEnv>) {
  return parsePagination(c.req.query());
}

export interface Authed {
  session: AuthSession;
  user: UserRecord;
  actor: ActorRecord;
  origin: string;
}

export async function requireUser(
  c: Context<AppEnv>,
): Promise<Authed | Response> {
  const session = await authenticateRequest(c);
  if (session == null) {
    c.header("WWW-Authenticate", 'Bearer realm="Mastodon"');
    return mastodonError(
      c,
      "invalid_token",
      "The access token is invalid",
      401,
    );
  }
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  return { session, user: session.user, actor, origin };
}

/** OAuth `write` or any Misskey `write:*` permission. */
export function allowsWrite(session: AuthSession): boolean {
  return session.scope.some(
    (scope) => scope === "write" || scope.startsWith("write:"),
  );
}

/** `follow` scope or any write scope may change follow state. */
export function allowsFollow(session: AuthSession): boolean {
  return (
    allowsWrite(session) ||
    session.scope.some(
      (scope) => scope === "follow" || scope.startsWith("follow:"),
    )
  );
}

export function requireFollow(
  c: Context<AppEnv>,
  session: AuthSession,
): Response | null {
  if (allowsFollow(session)) return null;
  return mastodonError(
    c,
    "insufficient_scope",
    "This action requires the follow scope",
    403,
  );
}

export function requireWrite(
  c: Context<AppEnv>,
  session: AuthSession,
): Response | null {
  if (allowsWrite(session)) return null;
  return mastodonError(
    c,
    "insufficient_scope",
    "This action requires the write scope",
    403,
  );
}

export async function optionalViewer(c: Context<AppEnv>): Promise<ViewerRef> {
  const session = await authenticateRequest(c);
  if (session == null) return ANONYMOUS;
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  return { userId: session.user.id, actorId: actor.id };
}

/** Read model + serialization for one status, with the author's real counts. */
export async function renderStatus(
  c: Context<AppEnv>,
  post: PostRecord,
  viewer: ViewerRef,
  origin: string,
): Promise<Record<string, unknown> | null> {
  const view = await loadPostView(c.env.DB, post, viewer);
  if (view == null) return null;
  const author = await loadAccountView(c.env.DB, post.actor_id);
  return presentStatus(view, origin, author?.counts);
}

/** Read model + serialization for a page of statuses (empty account counts). */
export async function renderStatuses(
  c: Context<AppEnv>,
  posts: PostRecord[],
  viewer: ViewerRef,
  origin: string,
): Promise<Record<string, unknown>[]> {
  return presentStatuses(await loadPostViews(c.env.DB, posts, viewer), origin);
}

export function viewerOf(auth: Authed): ViewerRef {
  return { userId: auth.user.id, actorId: auth.actor.id };
}

export async function resolveActor(
  c: Context<AppEnv>,
  idOrUsername: string,
): Promise<ActorRecord | null> {
  const byId = await findActorById(c.env.DB, idOrUsername);
  if (byId != null) return byId;
  const local = await findLocalActorByUsername(c.env.DB, idOrUsername);
  if (local != null) return local;
  const user = await findUserByUsername(c.env.DB, idOrUsername);
  if (user == null) return null;
  return await ensureLocalActor(
    c.env.DB,
    user,
    resolveOrigin(c.env, c.req.raw),
  );
}

export async function presentAccounts(
  db: D1Database,
  origin: string,
  actorIds: string[],
) {
  const actors = await findActorsByIds(db, actorIds);
  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  return actorIds.flatMap((id) => {
    const actor = byId.get(id);
    return actor == null
      ? []
      : [presentAccount(accountViewWithoutCounts(actor), origin)];
  });
}

export async function requirePost(
  c: Context<AppEnv>,
  id: string,
): Promise<PostRecord | Response> {
  const post = await findPostById(c.env.DB, id);
  if (post == null || post.deleted_at != null) {
    return mastodonError(c, "not_found", "status not found", 404);
  }
  return post;
}

export function pageIds(
  ids: string[],
  options: { limit: number; maxId?: string },
) {
  const filtered =
    options.maxId == null ? ids : ids.filter((id) => id < options.maxId!);
  return filtered.sort((a, b) => (a < b ? 1 : -1)).slice(0, options.limit);
}

/** Batching variant of {@link presentAnnounceEntry} for account status pages. */
export async function presentAnnounceEntries(
  db: D1Database,
  origin: string,
  announces: Array<{
    id: string;
    created_at: string;
    actor_id: string;
    post_id: string;
  }>,
  viewer: ViewerRef,
): Promise<Record<string, unknown>[]> {
  if (announces.length === 0) return [];

  const postIds = [...new Set(announces.map((announce) => announce.post_id))];
  const postById = await findPostsByIds(db, postIds);
  const targets = postIds.flatMap((id) => {
    const post = postById.get(id);
    return post == null ? [] : [post];
  });
  const visible = await filterVisiblePosts(db, targets, viewer.actorId);
  const originals = await loadPostViews(db, visible, viewer);
  const originalById = new Map(originals.map((view) => [view.post.id, view]));

  const boosterIds = [
    ...new Set(announces.map((announce) => announce.actor_id)),
  ];
  const boosters = await loadAccountViews(db, boosterIds);
  const boosterById = new Map(
    boosters.map((view) => [view.actor.id, view] as const),
  );

  const state = await viewerStateForPosts(
    db,
    viewer.actorId,
    viewer.userId,
    visible.map((post) => post.id),
  );

  const out: Record<string, unknown>[] = [];
  for (const announce of announces) {
    const original = originalById.get(announce.post_id);
    const booster = boosterById.get(announce.actor_id);
    if (original == null || booster == null) continue;
    out.push(
      presentAnnounce(
        announce,
        booster,
        original,
        origin,
        state.reblogged.has(original.post.id),
      ),
    );
  }
  return out;
}

/** Boost wrapper for timelines; hidden when the viewer cannot see the original. */
export async function presentAnnounceEntry(
  db: D1Database,
  origin: string,
  announce: {
    id: string;
    created_at: string;
    actor_id: string;
    post_id: string;
  },
  viewer: ViewerRef,
): Promise<Record<string, unknown> | null> {
  const post = await findPostById(db, announce.post_id);
  if (post == null || post.deleted_at != null) return null;
  if (!(await canViewPost(db, post, viewer.actorId))) return null;
  const [original, booster, state] = await Promise.all([
    loadPostView(db, post, viewer),
    loadAccountView(db, announce.actor_id),
    viewerStateForPosts(db, viewer.actorId, viewer.userId, [post.id]),
  ]);
  if (original == null || booster == null) return null;
  return presentAnnounce(
    announce,
    booster,
    original,
    origin,
    state.reblogged.has(post.id),
  );
}
