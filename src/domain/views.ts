import type { ActorRecord } from "../db/tables/actors.ts";
import { findActorsByIds } from "../db/tables/actors.ts";
import {
  listNoteReactions,
  type ReactionSummary,
} from "../db/tables/emoji-reactions.ts";
import type { NotificationRecord } from "../db/tables/notifications.ts";
import { findPostsByIds, type PostRecord } from "../db/tables/posts.ts";
import type { FileRecord } from "../db/tables/files.ts";
import { loadPostViewRelations } from "../db/read-models/post-page.ts";
import { findFollowBetween } from "../db/tables/follows.ts";
import { hasRelation } from "../db/tables/relations.ts";
import {
  EMPTY_ACCOUNT_COUNTS,
  EMPTY_MISSKEY_COUNTS,
  loadAccountCounts,
  type AccountCounts,
  type MisskeyCounts,
} from "./accounts.ts";
import { loadAccountStatsForActors } from "../db/read-models/account-page.ts";
import { findUsersByIds, type UserRecord } from "../db/tables/users.ts";

/**
 * Read models shared by the facades.
 *
 * Routes call these loaders, then hand the result to the pure serializers in
 * `api/`. That keeps `api/` free of database access (see
 * `docs/architecture.md`) while avoiding a per-route join/aggregate soup.
 */

export interface ViewerRef {
  userId: string | null;
  actorId: string | null;
}

export const ANONYMOUS: ViewerRef = { userId: null, actorId: null };

export interface AccountView {
  actor: ActorRecord;
  counts: AccountCounts;
}

export interface PostCounts {
  replies: number;
  reblogs: number;
  favourites: number;
}

export interface PostViewerState {
  favourited: boolean;
  reblogged: boolean;
  bookmarked: boolean;
}

export interface PostView {
  post: PostRecord;
  actor: ActorRecord;
  /** Author of the post this one replies to, for `in_reply_to_account_id`. */
  replyToActorId: string | null;
  /** Quote target, when `post.renote_id` is set. */
  renote: { post: PostRecord; actor: ActorRecord } | null;
  counts: PostCounts;
  viewer: PostViewerState;
  tags: string[];
  reactions: ReactionSummary;
  /** Attached drive files, in attachment order. */
  files: FileRecord[];
}

export interface NotificationView {
  notification: NotificationRecord;
  actor: ActorRecord;
  post: PostView | null;
}

const NO_REACTIONS: ReactionSummary = {
  count: 0,
  byEmoji: {},
  myReaction: null,
};

/**
 * View for a post that was just created by the viewer.
 *
 * A new post has no interactions, no tags until they are passed in, and no
 * viewer state, so building it directly avoids the read queries `loadPostView`
 * would run. Callers that need parent/quote context pass it in.
 */
export function newPostView(
  post: PostRecord,
  actor: ActorRecord,
  options: {
    replyToActorId?: string | null;
    renote?: { post: PostRecord; actor: ActorRecord } | null;
    tags?: string[];
    files?: FileRecord[];
  } = {},
): PostView {
  return {
    post,
    actor,
    replyToActorId: options.replyToActorId ?? null,
    renote: options.renote ?? null,
    counts: { replies: 0, reblogs: 0, favourites: 0 },
    viewer: { favourited: false, reblogged: false, bookmarked: false },
    tags: options.tags ?? [],
    reactions: NO_REACTIONS,
    files: options.files ?? [],
  };
}

export async function loadPostViews(
  db: D1Database,
  posts: PostRecord[],
  viewer: ViewerRef,
): Promise<PostView[]> {
  if (posts.length === 0) return [];

  const postIds = posts.map((post) => post.id);
  const actorIds = [...new Set(posts.map((post) => post.actor_id))];
  const parentIds = [
    ...new Set(
      posts.flatMap((post) =>
        post.in_reply_to_id == null ? [] : [post.in_reply_to_id],
      ),
    ),
  ];
  const renoteIds = [
    ...new Set(
      posts.flatMap((post) => (post.renote_id == null ? [] : [post.renote_id])),
    ),
  ];
  const relations = await loadPostViewRelations(db, {
    postIds,
    actorIds,
    parentIds,
    renoteIds,
    viewerActorId: viewer.actorId,
    viewerUserId: viewer.userId,
  });

  const renoteActorIds = [
    ...new Set([...relations.renotes.values()].map((post) => post.actor_id)),
  ].filter((id) => !actorIds.includes(id));
  const renoteActors = await findActorsByIds(db, renoteActorIds);

  const actorsById = new Map(
    [...relations.actors, ...renoteActors].map((actor) => [actor.id, actor]),
  );
  const parentActorById = new Map(
    [...relations.parents.values()].map((parent) => [
      parent.id,
      parent.actor_id,
    ]),
  );
  return posts.flatMap((post) => {
    const actor = actorsById.get(post.actor_id);
    if (actor == null) return [];
    const renotePost =
      post.renote_id == null
        ? null
        : (relations.renotes.get(post.renote_id) ?? null);
    const renoteActor =
      renotePost == null ? null : (actorsById.get(renotePost.actor_id) ?? null);
    return [
      {
        post,
        actor,
        replyToActorId:
          post.in_reply_to_id == null
            ? null
            : (parentActorById.get(post.in_reply_to_id) ?? null),
        renote:
          renotePost == null || renoteActor == null
            ? null
            : { post: renotePost, actor: renoteActor },
        counts: {
          replies: relations.engagement.replies.get(post.id) ?? 0,
          reblogs: relations.engagement.announces.get(post.id) ?? 0,
          favourites: relations.engagement.favourites.get(post.id) ?? 0,
        },
        viewer: {
          favourited: relations.viewerState.favourited.has(post.id),
          reblogged: relations.viewerState.reblogged.has(post.id),
          bookmarked: relations.viewerState.bookmarked.has(post.id),
        },
        tags: relations.tags.get(post.id) ?? [],
        reactions: relations.reactions.get(post.id) ?? NO_REACTIONS,
        files: relations.files.get(post.id) ?? [],
      },
    ];
  });
}

export async function loadPostView(
  db: D1Database,
  post: PostRecord,
  viewer: ViewerRef,
): Promise<PostView | null> {
  const [view] = await loadPostViews(db, [post], viewer);
  return view ?? null;
}

/** Account with real follower/status counts, or null when the actor is gone. */
export async function loadAccountView(
  db: D1Database,
  actorId: string,
): Promise<AccountView | null> {
  const [actor] = await findActorsByIds(db, [actorId]);
  if (actor == null) return null;
  return { actor, counts: await loadAccountCounts(db, actorId) };
}

/** Accounts in the requested order; unknown ids are dropped. */
export async function loadAccountViews(
  db: D1Database,
  actorIds: string[],
): Promise<AccountView[]> {
  const actors = await findActorsByIds(db, actorIds);
  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  const stats = await loadAccountStatsForActors(db, actorIds);
  const views: AccountView[] = [];
  for (const id of actorIds) {
    const actor = byId.get(id);
    if (actor == null) continue;
    views.push({ actor, counts: stats.get(actor.id) ?? EMPTY_ACCOUNT_COUNTS });
  }
  return views;
}

/** Accounts using the empty counts, for statuses embedded in pages. */
export function accountViewWithoutCounts(actor: ActorRecord): AccountView {
  return { actor, counts: EMPTY_ACCOUNT_COUNTS };
}

export async function loadNotificationViews(
  db: D1Database,
  rows: NotificationRecord[],
  viewer: ViewerRef,
): Promise<NotificationView[]> {
  const actorIds = [...new Set(rows.map((row) => row.actor_id))];
  const actors = await findActorsByIds(db, actorIds);
  const actorsById = new Map(actors.map((actor) => [actor.id, actor]));

  const postIds = rows.flatMap((row) =>
    row.post_id == null ? [] : [row.post_id],
  );
  const postsById = await findPostsByIds(db, [...new Set(postIds)]);
  const posts = [...new Set(postIds)].flatMap((id) => {
    const post = postsById.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  const views = await loadPostViews(db, posts, viewer);
  const viewsByPost = new Map(views.map((view) => [view.post.id, view]));

  // Misskey hard-deletes notes, so notifications pointing at a removed note
  // disappear via the FK cascade. FedifaaS soft-deletes, so drop those rows
  // here; the client assumes note-based notifications always have a note.
  const noteTypes = new Set([
    "favourite",
    "reblog",
    "mention",
    "reply",
    "quote",
    "reaction",
  ]);

  return rows.flatMap((row) => {
    const actor = actorsById.get(row.actor_id);
    if (actor == null) return [];
    const post =
      row.post_id == null ? null : (viewsByPost.get(row.post_id) ?? null);
    if (noteTypes.has(row.type) && post == null) return [];
    return [{ notification: row, actor, post }];
  });
}

export interface MisskeyUserView {
  actor: ActorRecord;
  counts: MisskeyCounts;
  profile: UserRecord | null;
}

/** Misskey users with real counters, in the requested order. */
export async function loadMisskeyUserViews(
  db: D1Database,
  actorIds: string[],
): Promise<MisskeyUserView[]> {
  const actors = await findActorsByIds(db, actorIds);
  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  const userIds = [
    ...new Set(
      actors.flatMap((actor) => (actor.user_id == null ? [] : [actor.user_id])),
    ),
  ];
  const profiles = await findUsersByIds(db, userIds);
  const profileByUserId = new Map(profiles.map((user) => [user.id, user]));
  const stats = await loadAccountStatsForActors(db, actorIds, {
    publicOnly: true,
  });
  const views: MisskeyUserView[] = [];
  for (const id of actorIds) {
    const actor = byId.get(id);
    if (actor == null) continue;
    const counts = stats.get(actor.id);
    views.push({
      actor,
      counts:
        counts == null
          ? EMPTY_MISSKEY_COUNTS
          : {
              followers: counts.followers,
              following: counts.following,
              notes: counts.statuses,
            },
      profile:
        actor.user_id == null
          ? null
          : (profileByUserId.get(actor.user_id) ?? null),
    });
  }
  return views;
}

export interface RelationshipView {
  id: string;
  following: boolean;
  followedBy: boolean;
  requested: boolean;
  blocking: boolean;
  muting: boolean;
}

/** Viewer ↔ target relation flags, or null when the target actor is gone. */
export async function loadRelationship(
  db: D1Database,
  userId: string,
  viewerActorId: string,
  targetId: string,
): Promise<RelationshipView | null> {
  const target = await findActorsByIds(db, [targetId]).then((rows) => rows[0]);
  if (target == null) return null;

  const [following, followedBy, blocking, muting] = await Promise.all([
    findFollowBetween(db, viewerActorId, target.id),
    findFollowBetween(db, target.id, viewerActorId),
    hasRelation(db, "block", userId, target.id),
    hasRelation(db, "mute", userId, target.id),
  ]);

  return {
    id: target.id,
    following: following?.state === "accepted",
    followedBy: followedBy?.state === "accepted",
    requested: following?.state === "pending",
    blocking,
    muting,
  };
}

export interface NoteReactionView {
  id: string;
  reaction: string;
  createdAt: string;
  actor: ActorRecord;
}

/** Reactions on a note, with the reacting actors, newest first. */
export async function loadNoteReactionViews(
  db: D1Database,
  postId: string,
  limit: number,
): Promise<NoteReactionView[]> {
  const rows = await listNoteReactions(db, postId, limit);
  const actors = await findActorsByIds(db, [
    ...new Set(rows.map((row) => row.actor_id)),
  ]);
  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  return rows.flatMap((row) => {
    const actor = byId.get(row.actor_id);
    if (actor == null) return [];
    return [
      {
        id: row.id,
        reaction: row.reaction,
        createdAt: row.created_at,
        actor,
      },
    ];
  });
}
