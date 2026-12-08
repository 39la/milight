import {
  and,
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

import { orm } from "./client.ts";
import { actors, note_files, post_tags, posts } from "./schema.ts";

export type PostRecord = typeof posts.$inferSelect;

export interface NewPost {
  id: string;
  actor_id: string;
  uri: string;
  url: string | null;
  type: string;
  content_html: string;
  content_source: string | null;
  summary: string | null;
  sensitive: number;
  visibility: string;
  language: string | null;
  published_at: string;
  in_reply_to_id?: string | null;
  in_reply_to_uri: string | null;
  renote_id?: string | null;
  raw_json: string | null;
  is_local: number;
  created_at: string;
  updated_at: string;
}

export interface PostPageOptions {
  limit: number;
  maxId?: string;
  sinceId?: string;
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

export async function insertPost(
  db: D1Database,
  post: NewPost,
): Promise<PostRecord> {
  const [stored] = await orm(db)
    .insert(posts)
    .values(post)
    .onConflictDoUpdate({
      target: posts.uri,
      set: {
        content_html: post.content_html,
        summary: post.summary,
        sensitive: post.sensitive,
        updated_at: post.updated_at,
      },
    })
    .returning();

  if (stored == null) {
    throw new Error(`failed to store post ${post.uri}`);
  }
  return stored;
}

/**
 * Inserts a post together with its hashtags and attached files.
 *
 * New-note creation used to do three separate D1 writes. The post insert uses
 * RETURNING, while tags and files are independent, so all three go in one
 * `batch()`.
 */
export async function insertPostWithRelations(
  db: D1Database,
  post: NewPost,
  tags: string[],
  fileIds: string[],
): Promise<PostRecord> {
  const client = orm(db);
  const statements = [
    client
      .insert(posts)
      .values(post)
      .onConflictDoUpdate({
        target: posts.uri,
        set: {
          content_html: post.content_html,
          summary: post.summary,
          sensitive: post.sensitive,
          updated_at: post.updated_at,
        },
      })
      .returning(),
    ...(tags.length === 0
      ? []
      : [
          client
            .insert(post_tags)
            .values(tags.map((tag) => ({ post_id: post.id, tag })))
            .onConflictDoNothing({
              target: [post_tags.post_id, post_tags.tag],
            }),
        ]),
    ...(fileIds.length === 0
      ? []
      : [
          client
            .insert(note_files)
            .values(
              fileIds.map((fileId, position) => ({
                post_id: post.id,
                file_id: fileId,
                position,
              })),
            )
            .onConflictDoNothing(),
        ]),
  ];
  const results = (await client.batch(
    statements as [
      (typeof statements)[number],
      ...(typeof statements)[number][],
    ],
  )) as [PostRecord[], ...unknown[]];
  const stored = results[0][0];
  if (stored == null) {
    throw new Error(`failed to store post ${post.uri}`);
  }
  return stored;
}

function pageConditions(options: PostPageOptions) {
  return [
    ...(options.maxId == null ? [] : [lt(posts.id, options.maxId)]),
    ...(options.sinceId == null ? [] : [gt(posts.id, options.sinceId)]),
  ];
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
    .orderBy(desc(posts.id))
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
    .orderBy(desc(posts.id))
    .limit(options.limit);
}

export async function listPublicPosts(
  db: D1Database,
  options: PostPageOptions & { localOnly?: boolean },
): Promise<PostRecord[]> {
  return await orm(db)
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
    .orderBy(desc(posts.id))
    .limit(options.limit);
}

export interface PublicNoteFilters extends PostPageOptions {
  localOnly?: boolean;
  /** Remote host filter (`notes` endpoint extension; Misskey uses `local`). */
  host?: string;
  reply?: boolean;
  renote?: boolean;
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
  ];

  const rows = await orm(db)
    .select({ post: posts })
    .from(posts)
    .innerJoin(actors, eq(actors.id, posts.actor_id))
    .where(and(...conditions))
    .orderBy(desc(posts.id))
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

export async function countPublicPosts(db: D1Database): Promise<number> {
  const row = await orm(db)
    .select({ count: count() })
    .from(posts)
    .where(
      and(
        isNull(posts.deleted_at),
        inArray(posts.visibility, ["public", "unlisted"]),
      ),
    )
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
export async function listHomePosts(
  db: D1Database,
  viewerActorId: string,
  followingActorIds: string[],
  options: PostPageOptions,
): Promise<PostRecord[]> {
  // The viewer sees all of their own posts (including `direct`) plus the
  // non-direct posts of the accounts they follow.
  const scope =
    followingActorIds.length === 0
      ? eq(posts.actor_id, viewerActorId)
      : or(
          eq(posts.actor_id, viewerActorId),
          inArray(posts.actor_id, followingActorIds),
        );

  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        scope,
        isNull(posts.deleted_at),
        or(
          eq(posts.actor_id, viewerActorId),
          inArray(posts.visibility, ["public", "unlisted", "followers"]),
        ),
        ...pageConditions(options),
      ),
    )
    .orderBy(desc(posts.id))
    .limit(options.limit);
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
  options: { limit: number; maxId?: string },
): Promise<PostRecord[]> {
  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.in_reply_to_id, postId),
        isNull(posts.deleted_at),
        ...(options.maxId == null ? [] : [lt(posts.id, options.maxId)]),
      ),
    )
    .orderBy(desc(posts.id))
    .limit(options.limit);
}

export async function countReplies(db: D1Database): Promise<number> {
  const row = await orm(db)
    .select({ count: count() })
    .from(posts)
    .where(and(isNotNull(posts.in_reply_to_id), isNull(posts.deleted_at)))
    .get();
  return row?.count ?? 0;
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

/** Posts that reply to any of the given author's posts (Misskey "replies"). */
export async function listRepliesToActor(
  db: D1Database,
  actorId: string,
  options: { limit: number; maxId?: string },
): Promise<PostRecord[]> {
  const own = await orm(db)
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.actor_id, actorId), isNull(posts.deleted_at)));
  if (own.length === 0) return [];

  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        inArray(
          posts.in_reply_to_id,
          own.map((row) => row.id),
        ),
        isNull(posts.deleted_at),
        ...(options.maxId == null ? [] : [lt(posts.id, options.maxId)]),
      ),
    )
    .orderBy(desc(posts.id))
    .limit(options.limit);
}

/** Local posts whose source mentions `@username`. */
export async function listPostsMentioning(
  db: D1Database,
  username: string,
  options: { limit: number; maxId?: string },
): Promise<PostRecord[]> {
  return await orm(db)
    .select()
    .from(posts)
    .where(
      and(
        eq(posts.is_local, 1),
        isNull(posts.deleted_at),
        sql`${posts.content_source} like ${`%@${username}%`}`,
        ...(options.maxId == null ? [] : [lt(posts.id, options.maxId)]),
      ),
    )
    .orderBy(desc(posts.id))
    .limit(options.limit);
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
