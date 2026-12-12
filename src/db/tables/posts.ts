import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";

import { batchRows, chunk, orm, type Database, type Query } from "../client.ts";
import type { PageIds } from "../pagination.ts";
import { actors, post_mentions, post_tags, posts } from "../schema.ts";

export type PostRecord = typeof posts.$inferSelect;

export type NewPost = typeof posts.$inferInsert;

export interface PostPageOptions extends PageIds {
  /** `false` excludes replies; `undefined` leaves them in. */
  withReplies?: boolean;
  /** Only notes that have at least one attachment. */
  onlyWithFiles?: boolean;
}

function pageConditions(options: PostPageOptions) {
  return [
    ...(options.maxId == null ? [] : [lt(posts.id, options.maxId)]),
    ...(options.sinceId == null ? [] : [gt(posts.id, options.sinceId)]),
    ...(options.sinceDate == null
      ? []
      : [gt(posts.published_at, options.sinceDate)]),
    ...(options.untilDate == null
      ? []
      : [lt(posts.published_at, options.untilDate)]),
    ...(options.withReplies === false ? [isNull(posts.in_reply_to_id)] : []),
    ...(options.onlyWithFiles
      ? [
          sql`exists (select 1 from note_files where note_files.post_id = ${posts.id})`,
        ]
      : []),
  ];
}

function postOrder(options: PostPageOptions) {
  return options.ascending ? asc(posts.id) : desc(posts.id);
}

export async function findPostById(
  db: D1Database,
  id: string,
): Promise<PostRecord | null> {
  return (
    (await orm(db).select().from(posts).where(eq(posts.id, id)).get()) ?? null
  );
}

export async function findPostByUri(
  db: D1Database,
  uri: string,
): Promise<PostRecord | null> {
  return (
    (await orm(db).select().from(posts).where(eq(posts.uri, uri)).get()) ?? null
  );
}

/** Finds posts by id as a map, for batched page loads. */
export async function findPostsByIds(
  db: D1Database,
  ids: string[],
): Promise<Map<string, PostRecord>> {
  if (ids.length === 0) return new Map();
  const client = orm(db);
  const rows = await batchRows<PostRecord>(
    db,
    chunk(ids).map((part) =>
      client.select().from(posts).where(inArray(posts.id, part)),
    ),
  );
  return new Map(rows.flat().map((row) => [row.id, row]));
}

/**
 * Inserts a remote post. Follows the insert-only rule: a duplicate URI (a
 * retried `Create`, or a race) returns the stored row instead of replacing
 * its content. Edits must go through `updateRemotePost`.
 */
export async function insertPost(
  db: D1Database,
  post: NewPost,
  extras: { tags?: string[]; mentionActorUris?: string[] } = {},
): Promise<PostRecord> {
  const [stored] = await orm(db)
    .insert(posts)
    .values(post)
    .onConflictDoNothing({ target: posts.uri })
    .returning();

  const result =
    stored ??
    (await findPostByUri(db, post.uri)) ??
    (() => {
      throw new Error(`failed to store post ${post.uri}`);
    })();

  const tags = [...new Set(extras.tags ?? [])];
  const mentions = [...new Set(extras.mentionActorUris ?? [])];
  if (tags.length > 0) {
    await orm(db)
      .insert(post_tags)
      .values(tags.map((tag) => ({ post_id: result.id, tag })))
      .onConflictDoNothing({ target: [post_tags.post_id, post_tags.tag] });
  }
  if (mentions.length > 0) {
    await orm(db)
      .insert(post_mentions)
      .values(
        mentions.map((actorUri) => ({
          post_id: result.id,
          actor_uri: actorUri,
        })),
      )
      .onConflictDoNothing({
        target: [post_mentions.post_id, post_mentions.actor_uri],
      });
  }
  return result;
}

export async function listPostsByActor(
  db: D1Database,
  actorId: string,
  options: PostPageOptions & { visibilities?: string[] },
): Promise<PostRecord[]> {
  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.actor_id, actorId),
        isNull(posts.deleted_at),
        ...(options.visibilities == null
          ? []
          : [inArray(posts.visibility, options.visibilities)]),
        ...pageConditions(options),
      ),
    )
    .orderBy(postOrder(options))
    .limit(options.limit);
}

/** Notes that quote `postId` (Misskey `notes/renotes` includes these). */
export async function listPostsRenoting(
  db: D1Database,
  postId: string,
  options: PostPageOptions,
): Promise<PostRecord[]> {
  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.renote_id, postId),
        isNull(posts.deleted_at),
        ...pageConditions(options),
      ),
    )
    .orderBy(postOrder(options))
    .limit(options.limit);
}

export function listPublicPostsQuery(
  client: Database,
  options: PostPageOptions & { localOnly?: boolean },
) {
  return client
    .select()
    .from(posts)
    .where(
      and(
        isNull(posts.deleted_at),
        // `unlisted` (`home` in Misskey) is excluded from public timelines.
        eq(posts.visibility, "public"),
        ...(options.localOnly ? [eq(posts.is_local, 1)] : []),
        ...pageConditions(options),
      ),
    )
    .orderBy(postOrder(options))
    .limit(options.limit);
}

export async function listPublicPosts(
  db: D1Database,
  options: PostPageOptions & { localOnly?: boolean },
): Promise<PostRecord[]> {
  return await listPublicPostsQuery(orm(db), options);
}

export interface PublicNoteFilters extends PostPageOptions {
  localOnly?: boolean;
  /** Remote host filter (`notes` endpoint extension; Misskey uses `local`). */
  host?: string;
  reply?: boolean;
  renote?: boolean;
  /** Two-way media filter used by the `notes` endpoint. */
  files?: boolean;
}

/**
 * Public note search for the `notes` endpoint. Unlike `listPublicPosts`, this
 * joins actors so it can filter by local/host; callers handle `withFiles` and
 * `poll` because the schema has no file/poll columns yet.
 */
export async function listPublicNotes(
  db: D1Database,
  options: PublicNoteFilters,
): Promise<PostRecord[]> {
  const conditions = [
    isNull(posts.deleted_at),
    eq(posts.visibility, "public"),
    ...pageConditions(options),
    ...(options.localOnly ? [isNull(actors.domain)] : []),
    ...(options.host == null ? [] : [eq(actors.domain, options.host)]),
    ...(options.reply === undefined
      ? []
      : [
          options.reply
            ? isNotNull(posts.in_reply_to_id)
            : isNull(posts.in_reply_to_id),
        ]),
    ...(options.renote === undefined
      ? []
      : [
          options.renote ? isNotNull(posts.renote_id) : isNull(posts.renote_id),
        ]),
    ...(options.files === undefined
      ? []
      : [
          options.files
            ? sql`exists (select 1 from note_files where note_files.post_id = ${posts.id})`
            : sql`not exists (select 1 from note_files where note_files.post_id = ${posts.id})`,
        ]),
  ];

  const rows = await orm(db)
    .select({ post: posts })
    .from(posts)
    .innerJoin(actors, eq(actors.id, posts.actor_id))
    .where(and(...conditions))
    .orderBy(postOrder(options))
    .limit(options.limit);
  return rows.map((row) => row.post);
}

export async function countLocalPosts(db: D1Database): Promise<number> {
  const row = await orm(db)
    .select({ count: count() })
    .from(posts)
    .where(and(eq(posts.is_local, 1), isNull(posts.deleted_at)))
    .get();
  return row?.count ?? 0;
}

export async function softDeletePostByUri(
  db: D1Database,
  uri: string,
  now: string,
): Promise<PostRecord | null> {
  await orm(db)
    .update(posts)
    .set({ deleted_at: now, updated_at: now })
    .where(and(eq(posts.uri, uri), isNull(posts.deleted_at)));
  return await findPostByUri(db, uri);
}

/**
 * Posts that belong on a user's home timeline: the user's own posts plus posts
 * from the actors they follow. Followers-only posts are only reachable from
 * followed actors or the author.
 */
export function listHomePostsQueries(
  client: Database,
  viewerActorId: string,
  followingActorIds: string[],
  options: PostPageOptions,
): Query[] {
  // The viewer sees all of their own posts (including `direct`) plus the
  // non-direct posts of the accounts they follow. The follow list can be
  // long, so each chunk is a separate statement in one batch.
  const parts =
    followingActorIds.length === 0 ? [[]] : chunk(followingActorIds);
  return parts.map((part) =>
    client
      .select()
      .from(posts)
      .where(
        and(
          part.length === 0
            ? eq(posts.actor_id, viewerActorId)
            : or(
                eq(posts.actor_id, viewerActorId),
                inArray(posts.actor_id, part),
              ),
          isNull(posts.deleted_at),
          or(
            eq(posts.actor_id, viewerActorId),
            inArray(posts.visibility, ["public", "unlisted", "followers"]),
          ),
          ...pageConditions(options),
        ),
      )
      .orderBy(postOrder(options))
      .limit(options.limit),
  );
}

export async function listHomePosts(
  db: D1Database,
  viewerActorId: string,
  followingActorIds: string[],
  options: PostPageOptions,
): Promise<PostRecord[]> {
  const rows = await batchRows<PostRecord>(
    db,
    listHomePostsQueries(orm(db), viewerActorId, followingActorIds, options),
  );
  const byId = new Map(rows.flat().map((row) => [row.id, row]));
  return [...byId.values()]
    .sort((a, b) => b.id.localeCompare(a.id))
    .slice(0, options.limit);
}

/** Number of direct replies for each post in a page. */
/** Parent chain for a status, oldest first. Stops at a cycle or 40 hops. */
export async function listAncestors(
  db: D1Database,
  post: PostRecord,
): Promise<PostRecord[]> {
  const ancestors: PostRecord[] = [];
  let current = post;
  for (let depth = 0; depth < 40; depth++) {
    if (current.in_reply_to_id == null) break;
    const parent = await findPostById(db, current.in_reply_to_id);
    if (parent == null || parent.deleted_at != null) break;
    ancestors.unshift(parent);
    current = parent;
  }
  return ancestors;
}

/** Direct children of a post, newest first (Misskey `notes/children`). */
export async function listDescendants(
  db: D1Database,
  postId: string,
  options: PostPageOptions,
): Promise<PostRecord[]> {
  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        or(
          eq(posts.in_reply_to_id, postId),
          and(
            eq(posts.renote_id, postId),
            or(
              isNotNull(posts.content_source),
              isNotNull(posts.summary),
              isNotNull(posts.poll),
              sql`exists (select 1 from note_files where note_files.post_id = ${posts.id})`,
            ),
          ),
        ),
        isNull(posts.deleted_at),
        ...pageConditions(options),
      ),
    )
    .orderBy(postOrder(options))
    .limit(options.limit);
}

export async function updatePostContent(
  db: D1Database,
  id: string,
  values: {
    content_html: string;
    content_source: string;
    summary: string | null;
    sensitive: number;
    updated_at: string;
  },
): Promise<PostRecord | null> {
  await orm(db)
    .update(posts)
    .set({ ...values, edited_at: values.updated_at })
    .where(and(eq(posts.id, id), isNull(posts.deleted_at)));
  return await findPostById(db, id);
}

/** Direct replies to one note, for Misskey `notes/replies`. */
export async function listRepliesToPost(
  db: D1Database,
  postId: string,
  options: PostPageOptions,
): Promise<PostRecord[]> {
  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.in_reply_to_id, postId),
        isNull(posts.deleted_at),
        ...pageConditions(options),
      ),
    )
    .orderBy(postOrder(options))
    .limit(options.limit);
}

/** Notes that mention the actor (or address it as a specified recipient). */
export async function listPostsMentioningActor(
  db: D1Database,
  actorUri: string,
  options: PostPageOptions & {
    followingActorIds?: string[];
    visibility?: string;
  },
): Promise<PostRecord[]> {
  return await orm(db)
    .select({ post: posts })
    .from(post_mentions)
    .innerJoin(posts, eq(posts.id, post_mentions.post_id))
    .where(
      and(
        eq(post_mentions.actor_uri, actorUri),
        isNull(posts.deleted_at),
        ...pageConditions(options),
        ...(options.followingActorIds == null
          ? []
          : options.followingActorIds.length === 0
            ? [sql`0 = 1`]
            : [inArray(posts.actor_id, options.followingActorIds)]),
        ...(options.visibility == null
          ? []
          : [eq(posts.visibility, options.visibility)]),
      ),
    )
    .orderBy(postOrder(options))
    .limit(options.limit)
    .then((rows) => rows.map((row) => row.post));
}

/** Applies a remote Update to an existing post. */
export async function updateRemotePost(
  db: D1Database,
  uri: string,
  values: {
    content_html: string;
    summary: string | null;
    sensitive: number;
    updated_at: string;
  },
): Promise<PostRecord | null> {
  await orm(db)
    .update(posts)
    .set({
      content_html: values.content_html,
      summary: values.summary,
      sensitive: values.sensitive,
      edited_at: values.updated_at,
      updated_at: values.updated_at,
    })
    .where(eq(posts.uri, uri));
  return await findPostByUri(db, uri);
}

/** A post that exists and has not been deleted. */
export async function findLivePost(
  db: D1Database,
  id: string,
): Promise<PostRecord | null> {
  const post = await findPostById(db, id);
  if (post == null || post.deleted_at != null) return null;
  return post;
}

/**
 * All descendants of a post, breadth first, bounded by `limit`. Used for the
 * Mastodon context endpoint (direct replies alone are not a thread).
 */
export async function listDescendantTree(
  db: D1Database,
  postId: string,
  limit = 100,
): Promise<PostRecord[]> {
  const out: PostRecord[] = [];
  let frontier = [postId];
  while (frontier.length > 0 && out.length < limit) {
    const rows = await orm(db)
      .select()
      .from(posts)
      .where(
        and(inArray(posts.in_reply_to_id, frontier), isNull(posts.deleted_at)),
      )
      .orderBy(posts.id)
      .limit(limit - out.length);
    if (rows.length === 0) break;
    out.push(...rows);
    frontier = rows.map((row) => row.id);
  }
  return out;
}
