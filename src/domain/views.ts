import { and, eq, inArray, or } from "drizzle-orm";

import type { ActorRecord } from "../db/tables/actors.ts";
import { findActorsByIds } from "../db/tables/actors.ts";
import {
  listNoteReactions,
  listReactionActorDomains,
  type ReactionSummary,
} from "../db/tables/emoji-reactions.ts";
import type { NotificationRecord } from "../db/tables/notifications.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import type { FileRecord } from "../db/tables/files.ts";
import {
  listPostAttachments,
  type PostAttachmentRecord,
} from "../db/tables/post-attachments.ts";
import { listRemoteEmojiUrls } from "../db/tables/remote-emojis.ts";
import { loadPollVotes } from "../db/tables/polls.ts";
import { listCustomEmojis } from "../db/tables/emojis.ts";
import { htmlToText } from "../lib/html.ts";
import { parseCustomEmojiReaction } from "./reactions.ts";
import { loadPostViewRelations } from "../db/read-models/post-page.ts";
import { batch, batchRows, chunk, orm, type Query } from "../db/client.ts";
import {
  actors as actorsTable,
  blocks,
  follows,
  mutes,
  posts as postsTable,
} from "../db/schema.ts";
import {
  EMPTY_ACCOUNT_COUNTS,
  EMPTY_MISSKEY_COUNTS,
  loadAccountCounts,
  type AccountCounts,
  type MisskeyCounts,
} from "./accounts.ts";
import { loadAccountStatsForActors } from "../db/read-models/account-page.ts";
import { findUsersByIds, type UserRecord } from "../db/tables/users.ts";
import { filterVisiblePosts } from "./visibility.ts";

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
  /** Custom emoji used by the profile: shortcode → URL. */
  emojis?: Record<string, string>;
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

/** Local R2 upload or remote URL attachment, in attachment order. */
export interface AttachmentView {
  id: string;
  url: string;
  type: string;
  /** Display filename (remote attachments derive one from their URL). */
  name: string;
  /** Alt text / caption (Misskey `comment`, AP `Image.name`). */
  comment: string | null;
  size: number;
  width: number | null;
  height: number | null;
  isSensitive: boolean;
  createdAt: string;
  /** Local user or actor id; remote attachments use the note author. */
  userId: string | null;
  remote: boolean;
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
  /** Attached files (local uploads and remote URLs), in order. */
  files: AttachmentView[];
  /** Custom emoji used in the note: shortcode → URL. */
  emojis?: Record<string, string>;
  /** Custom emoji used by reactions: shortcode → URL. */
  reactionEmojis: Record<string, string>;
  /** Custom emoji advertised by the author. */
  actorEmojis: Record<string, string>;
  poll: {
    multiple: boolean;
    expiresAt: string | null;
    choices: Array<{ text: string; votes: number; isVoted: boolean }>;
  } | null;
}

function localAttachment(file: FileRecord): AttachmentView {
  return {
    id: file.id,
    url: file.url,
    type: file.type,
    name: file.name,
    comment: file.caption,
    size: file.size,
    width: file.width,
    height: file.height,
    isSensitive: file.is_sensitive === 1,
    createdAt: file.created_at,
    userId: file.user_id,
    remote: false,
  };
}

const MEDIA_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
};

function remoteFilename(row: PostAttachmentRecord): string {
  let base = "";
  try {
    const path = new URL(row.url).pathname;
    const last = path.split("/").filter(Boolean).at(-1);
    if (last != null) base = decodeURIComponent(last);
  } catch {
    base = "";
  }
  if (base === "") base = `attachment-${row.position}`;
  const hasExtension = /\.[A-Za-z0-9]{2,8}$/.test(base);
  if (hasExtension) return base.slice(0, 255);
  const extension = MEDIA_EXTENSIONS[row.media_type];
  return (extension == null ? base : `${base}.${extension}`).slice(0, 255);
}

function remoteAttachment(
  row: PostAttachmentRecord,
  post: PostRecord,
  actorId: string,
): AttachmentView {
  return {
    id: `remote-${post.id}-${row.position}`,
    url: row.url,
    type: row.media_type,
    name: remoteFilename(row),
    comment: row.name === "" ? null : row.name,
    size: 0,
    width: row.width,
    height: row.height,
    isSensitive: row.is_sensitive === 1,
    createdAt: post.published_at,
    userId: actorId,
    remote: true,
  };
}

const EMOJI_PATTERN = /:([A-Za-z0-9_+-]+):/g;

function textUsesEmoji(text: string): boolean {
  return /:[A-Za-z0-9_+-]+:/.test(text);
}

function usedEmojiNames(text: string): Set<string> {
  const names = new Set<string>();
  for (const match of text.matchAll(EMOJI_PATTERN)) {
    if (match[1] != null) names.add(match[1]);
  }
  return names;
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
    files: (options.files ?? []).map((file) => localAttachment(file)),
    emojis: {},
    reactionEmojis: {},
    actorEmojis: {},
    poll:
      post.poll == null
        ? null
        : {
            multiple: post.poll.multiple,
            expiresAt:
              post.poll.expiresAt == null
                ? null
                : new Date(post.poll.expiresAt).toISOString(),
            choices: post.poll.choices.map((text) => ({
              text,
              votes: 0,
              isVoted: false,
            })),
          },
  };
}

function emojiMapFor(
  post: PostRecord,
  actor: ActorRecord,
  local: Map<string, string>,
  remote: Map<string, Map<string, string>>,
): Record<string, string> {
  const names = usedEmojiNames(
    post.content_source ?? htmlToText(post.content_html),
  );
  const result: Record<string, string> = {};
  const remoteMap = actor.domain == null ? null : remote.get(actor.domain);
  for (const name of names) {
    const url = local.get(name) ?? remoteMap?.get(name);
    if (url != null) result[name] = url;
  }
  return result;
}

function reactionEmojiMap(
  reactions: ReactionSummary,
  local: Map<string, string>,
  remote: Map<string, Map<string, string>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const reaction of Object.keys(reactions.byEmoji)) {
    const parsed = parseCustomEmojiReaction(reaction);
    if (parsed == null) continue;
    let url: string | undefined;
    if (parsed.host != null) {
      url = remote.get(parsed.host)?.get(parsed.name);
    } else {
      url = local.get(parsed.name);
      if (url == null) {
        // Legacy rows may contain a remote emoji without its host; resolve it
        // from the reacting actors' cached emoji maps.
        for (const map of remote.values()) {
          url = map.get(parsed.name);
          if (url != null) break;
        }
      }
    }
    if (url != null) result[parsed.key] = url;
  }
  return result;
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

  // A renote/quote target keeps its own audience. Never nest a target the
  // viewer cannot currently see (or one that has since been deleted).
  const visibleRenotes = await filterVisiblePosts(
    db,
    [...relations.renotes.values()],
    viewer.actorId,
  );
  const visibleRenoteIds = new Set(visibleRenotes.map((post) => post.id));

  const renoteActorIds = [
    ...new Set(visibleRenotes.map((post) => post.actor_id)),
  ].filter((id) => !actorIds.includes(id));
  const renoteActors = await findActorsByIds(db, renoteActorIds);

  const baseDomains = [
    ...new Set(
      [...relations.actors, ...renoteActors].flatMap((actor) =>
        actor.domain == null ? [] : [actor.domain],
      ),
    ),
  ];
  const needsReactionEmoji = posts.some((post) =>
    Object.keys(relations.reactions.get(post.id)?.byEmoji ?? {}).some(
      (reaction) => reaction.startsWith(":") && reaction.endsWith(":"),
    ),
  );
  const reactionDomains = needsReactionEmoji
    ? await listReactionActorDomains(db, postIds)
    : [];
  const remoteDomains = [...new Set([...baseDomains, ...reactionDomains])];
  const hasRemotePosts = posts.some((post) => post.is_local === 0);
  const needsLocalEmoji =
    posts.some((post) =>
      textUsesEmoji(post.content_source ?? htmlToText(post.content_html)),
    ) ||
    posts.some((post) =>
      Object.keys(relations.reactions.get(post.id)?.byEmoji ?? {}).some(
        (reaction) => reaction.startsWith(":") && reaction.endsWith(":"),
      ),
    );
  const [remoteAttachments, remoteEmojiByDomain, localEmojis] =
    await Promise.all([
      hasRemotePosts
        ? listPostAttachments(db, postIds)
        : Promise.resolve(new Map<string, PostAttachmentRecord[]>()),
      remoteDomains.length === 0
        ? Promise.resolve(new Map<string, Map<string, string>>())
        : listRemoteEmojiUrls(db, remoteDomains),
      needsLocalEmoji ? listCustomEmojis(db) : Promise.resolve([]),
    ]);
  const pollVotes = await loadPollVotes(
    db,
    posts.filter((post) => post.poll != null).map((post) => post.id),
    viewer.actorId,
  );
  const localEmojiByCode = new Map(
    localEmojis.map((emoji) => [emoji.name, emoji.url]),
  );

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
      post.renote_id == null || !visibleRenoteIds.has(post.renote_id)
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
        files: [
          ...(relations.files.get(post.id) ?? []).map((file) =>
            localAttachment(file),
          ),
          ...(remoteAttachments.get(post.id) ?? []).map((row) =>
            remoteAttachment(row, post, actor.id),
          ),
        ],
        emojis: emojiMapFor(post, actor, localEmojiByCode, remoteEmojiByDomain),
        reactionEmojis: reactionEmojiMap(
          relations.reactions.get(post.id) ?? NO_REACTIONS,
          localEmojiByCode,
          remoteEmojiByDomain,
        ),
        actorEmojis: Object.fromEntries(
          (actor.domain == null
            ? []
            : (remoteEmojiByDomain.get(actor.domain) ?? [])
          ).entries(),
        ),
        poll:
          post.poll == null
            ? null
            : {
                multiple: post.poll.multiple,
                expiresAt:
                  post.poll.expiresAt == null
                    ? null
                    : new Date(post.poll.expiresAt).toISOString(),
                choices: post.poll.choices.map((text, index) => ({
                  text,
                  votes: pollVotes.get(post.id)?.counts[index] ?? 0,
                  isVoted: pollVotes.get(post.id)?.voted.has(index) ?? false,
                })),
              },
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
  const emojis = (await loadActorEmojiMaps(db, [actor])).get(actor.id) ?? {};
  return { actor, counts: await loadAccountCounts(db, actorId), emojis };
}

/** Accounts in the requested order; unknown ids are dropped. */
export async function loadAccountViews(
  db: D1Database,
  actorIds: string[],
): Promise<AccountView[]> {
  const actors = await findActorsByIds(db, actorIds);
  const byId = new Map(actors.map((actor) => [actor.id, actor]));
  const stats = await loadAccountStatsForActors(db, actorIds);
  const emojiMaps = await loadActorEmojiMaps(db, actors);
  const views: AccountView[] = [];
  for (const id of actorIds) {
    const actor = byId.get(id);
    if (actor == null) continue;
    views.push({
      actor,
      counts: stats.get(actor.id) ?? EMPTY_ACCOUNT_COUNTS,
      emojis: emojiMaps.get(actor.id) ?? {},
    });
  }
  return views;
}

/** Custom emoji used by one actor's profile. */
export async function loadActorEmojis(
  db: D1Database,
  actor: ActorRecord,
): Promise<Record<string, string>> {
  return (await loadActorEmojiMaps(db, [actor])).get(actor.id) ?? {};
}

/** Custom emoji used by each actor's profile: actor id → shortcode → URL. */
export async function loadActorEmojiMaps(
  db: D1Database,
  actors: ActorRecord[],
): Promise<Map<string, Record<string, string>>> {
  if (actors.length === 0) return new Map();
  const localActors = actors.filter(
    (actor) =>
      actor.domain == null &&
      (textUsesEmoji(actor.name) || textUsesEmoji(actor.summary)),
  );
  const domains = [
    ...new Set(
      actors.flatMap((actor) => (actor.domain == null ? [] : [actor.domain])),
    ),
  ];
  const [remoteByDomain, localEmojis] = await Promise.all([
    domains.length === 0
      ? Promise.resolve(new Map<string, Map<string, string>>())
      : listRemoteEmojiUrls(db, domains),
    localActors.length === 0 ? Promise.resolve([]) : listCustomEmojis(db),
  ]);
  const localMap: Record<string, string> = Object.fromEntries(
    localEmojis.map((emoji) => [emoji.name, emoji.url]),
  );

  const result = new Map<string, Record<string, string>>();
  for (const actor of actors) {
    result.set(
      actor.id,
      actor.domain == null
        ? localMap
        : Object.fromEntries(remoteByDomain.get(actor.domain) ?? []),
    );
  }
  return result;
}

/** Accounts using the empty counts, for statuses embedded in pages. */
export function accountViewWithoutCounts(
  actor: ActorRecord,
  emojis: Record<string, string> = {},
): AccountView {
  return { actor, counts: EMPTY_ACCOUNT_COUNTS, emojis };
}

export async function loadNotificationViews(
  db: D1Database,
  rows: NotificationRecord[],
  viewer: ViewerRef,
): Promise<NotificationView[]> {
  const actorIds = [...new Set(rows.map((row) => row.actor_id))];
  const postIds = [
    ...new Set(
      rows.flatMap((row) => (row.post_id == null ? [] : [row.post_id])),
    ),
  ];
  const client = orm(db);
  const queries: Query[] = [
    ...chunk(actorIds).map((part) =>
      client.select().from(actorsTable).where(inArray(actorsTable.id, part)),
    ),
    ...chunk(postIds).map((part) =>
      client.select().from(postsTable).where(inArray(postsTable.id, part)),
    ),
  ];
  const results = await batchRows<ActorRecord | PostRecord>(db, queries);
  const actorPartCount = chunk(actorIds).length;
  const actors = results
    .slice(0, actorPartCount)
    .flat() as unknown as ActorRecord[];
  const postRows = results
    .slice(actorPartCount)
    .flat() as unknown as PostRecord[];
  const actorsById = new Map(actors.map((actor) => [actor.id, actor]));
  const postsById = new Map(postRows.map((post) => [post.id, post]));
  const posts = postIds.flatMap((id) => {
    const post = postsById.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  // A notification may outlive the recipient's access to the note (for
  // example after unfollowing, or a mention in a more restricted post).
  // Only embed notes the viewer can currently see.
  const visiblePosts = await filterVisiblePosts(db, posts, viewer.actorId);
  // Visibility is checked above; the embedded note view keeps the caller's
  // existing personalisation budget (Misskey notification lists do not need
  // per-viewer favourite/bookmark lookups for the note itself).
  const views = await loadPostViews(db, visiblePosts, {
    userId: viewer.userId,
    actorId: null,
  });
  const viewsByPost = new Map(views.map((view) => [view.post.id, view]));

  // Misskey hard-deletes notes, so notifications pointing at a removed note
  // disappear via the FK cascade. milight soft-deletes, so drop those rows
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
    includeLatest: false,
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
  requestedBy: boolean;
  notify: string | null;
  withReplies: boolean;
  blocking: boolean;
  blockedBy: boolean;
  muting: boolean;
}

/**
 * Viewer ↔ target relation flags for several actors in one batch.
 *
 * Follows and blocks each cover both directions with one query per chunk;
 * mutes share the same batch. The result contains an entry for every target
 * (with false flags when no relation exists).
 */
export async function loadRelationshipsForActors(
  db: D1Database,
  userId: string,
  viewerActorId: string,
  targets: ActorRecord[],
): Promise<Map<string, RelationshipView>> {
  const out = new Map<string, RelationshipView>();
  if (targets.length === 0) return out;

  const targetById = new Map(targets.map((target) => [target.id, target]));
  const targetByUserId = new Map(
    targets.flatMap((target) =>
      target.user_id == null ? [] : [[target.user_id, target] as const],
    ),
  );
  const parts = chunk([...targetById.keys()]);
  const client = orm(db);
  const queries: Query[] = [];
  for (const part of parts) {
    const localUserIds = part.flatMap((id) => {
      const userIdValue = targetById.get(id)?.user_id;
      return userIdValue == null ? [] : [userIdValue];
    });
    const followCondition = or(
      and(
        eq(follows.follower_id, viewerActorId),
        inArray(follows.followee_id, part),
      ),
      and(
        eq(follows.followee_id, viewerActorId),
        inArray(follows.follower_id, part),
      ),
    );
    const blockForward = and(
      eq(blocks.user_id, userId),
      inArray(blocks.actor_id, part),
    );
    const blockCondition =
      localUserIds.length === 0
        ? blockForward
        : or(
            blockForward,
            and(
              eq(blocks.actor_id, viewerActorId),
              inArray(blocks.user_id, localUserIds),
            ),
          );
    queries.push(
      client
        .select({
          followerId: follows.follower_id,
          followeeId: follows.followee_id,
          state: follows.state,
          notify: follows.notify,
          withReplies: follows.with_replies,
        })
        .from(follows)
        .where(followCondition),
      client
        .select({ userId: blocks.user_id, actorId: blocks.actor_id })
        .from(blocks)
        .where(blockCondition),
      client
        .select({ actorId: mutes.actor_id })
        .from(mutes)
        .where(and(eq(mutes.user_id, userId), inArray(mutes.actor_id, part))),
    );
  }

  const results = (await batch(db, queries as [Query, ...Query[]])) as Array<
    Array<Record<string, unknown>>
  >;
  const followingByTarget = new Map<
    string,
    { state: string; notify: string | null; withReplies: number }
  >();
  const followedByTarget = new Map<
    string,
    { state: string; notify: string | null; withReplies: number }
  >();
  const blocking = new Set<string>();
  const blockedBy = new Set<string>();
  const muting = new Set<string>();

  for (let partIndex = 0; partIndex < parts.length; partIndex++) {
    const part = parts[partIndex]!;
    const followRows = (results[partIndex * 3] ?? []) as Array<{
      followerId: string;
      followeeId: string;
      state: string;
      notify: string | null;
      withReplies: number;
    }>;
    for (const row of followRows) {
      if (row.followerId === viewerActorId) {
        followingByTarget.set(row.followeeId, row);
      } else if (row.followeeId === viewerActorId) {
        followedByTarget.set(row.followerId, row);
      }
    }
    const blockRows = (results[partIndex * 3 + 1] ?? []) as Array<{
      userId: string;
      actorId: string;
    }>;
    for (const row of blockRows) {
      if (row.userId === userId) {
        blocking.add(row.actorId);
      } else if (row.actorId === viewerActorId) {
        const target = targetByUserId.get(row.userId);
        if (target != null) blockedBy.add(target.id);
      }
    }
    const muteRows = (results[partIndex * 3 + 2] ?? []) as Array<{
      actorId: string;
    }>;
    for (const row of muteRows) muting.add(row.actorId);

    for (const targetId of part) {
      const following = followingByTarget.get(targetId) ?? null;
      const followedBy = followedByTarget.get(targetId) ?? null;
      out.set(targetId, {
        id: targetId,
        following: following?.state === "accepted",
        followedBy: followedBy?.state === "accepted",
        requested: following?.state === "pending",
        requestedBy: followedBy?.state === "pending",
        notify: following?.notify ?? null,
        withReplies: following?.withReplies === 1,
        blocking: blocking.has(targetId),
        blockedBy: blockedBy.has(targetId),
        muting: muting.has(targetId),
      });
    }
  }
  return out;
}

/** Viewer ↔ target relation flags, or null when the target actor is gone. */
export async function loadRelationship(
  db: D1Database,
  userId: string,
  viewerActorId: string,
  targetId: string,
  knownTarget?: ActorRecord | null,
): Promise<RelationshipView | null> {
  const target =
    knownTarget === undefined
      ? await findActorsByIds(db, [targetId]).then((rows) => rows[0])
      : knownTarget;
  if (target == null) return null;
  return (
    (await loadRelationshipsForActors(db, userId, viewerActorId, [target])).get(
      target.id,
    ) ?? null
  );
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
  options: {
    limit: number;
    maxId?: string;
    sinceId?: string;
    type?: string | null;
  },
): Promise<NoteReactionView[]> {
  const rows = await listNoteReactions(db, postId, options);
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
