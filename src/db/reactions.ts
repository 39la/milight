import { and, count, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

import { orm } from "./client.ts";
import { actors, announces, bookmarks, favourites, posts } from "./schema.ts";

/**
 * Favourites, announces (boosts), and bookmarks.
 *
 * Favourites and announces are keyed by the acting actor because remote actors
 * can like and boost local posts. Bookmarks are private to a local user.
 */

export type FavouriteRecord = typeof favourites.$inferSelect;
export type AnnounceRecord = typeof announces.$inferSelect;

export interface PageIds {
  limit: number;
  maxId?: string;
  sinceId?: string;
}

function idConditions(column: AnySQLiteColumn, options: PageIds) {
  return [
    ...(options.maxId == null ? [] : [lt(column, options.maxId)]),
    ...(options.sinceId == null ? [] : [gt(column, options.sinceId)]),
  ];
}

export async function addFavourite(
  db: D1Database,
  input: {
    id: string;
    actorId: string;
    postId: string;
    uri: string;
    createdAt: string;
  },
): Promise<boolean> {
  const inserted = await orm(db)
    .insert(favourites)
    .values({
      id: input.id,
      actor_id: input.actorId,
      post_id: input.postId,
      uri: input.uri,
      created_at: input.createdAt,
    })
    .onConflictDoNothing({
      target: [favourites.actor_id, favourites.post_id],
    })
    .returning({ id: favourites.id });
  return inserted.length > 0;
}

export async function removeFavourite(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<FavouriteRecord | null> {
  const removed = await orm(db)
    .delete(favourites)
    .where(
      and(eq(favourites.actor_id, actorId), eq(favourites.post_id, postId)),
    )
    .returning();
  return removed[0] ?? null;
}

export async function findFavourite(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<FavouriteRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(favourites)
      .where(
        and(eq(favourites.actor_id, actorId), eq(favourites.post_id, postId)),
      )
      .get()) ?? null
  );
}

export async function addAnnounce(
  db: D1Database,
  input: {
    id: string;
    actorId: string;
    postId: string;
    uri: string;
    createdAt: string;
  },
): Promise<boolean> {
  const inserted = await orm(db)
    .insert(announces)
    .values({
      id: input.id,
      actor_id: input.actorId,
      post_id: input.postId,
      uri: input.uri,
      created_at: input.createdAt,
    })
    .onConflictDoNothing({
      target: [announces.actor_id, announces.post_id],
    })
    .returning({ id: announces.id });
  return inserted.length > 0;
}

export async function removeAnnounce(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<AnnounceRecord | null> {
  const removed = await orm(db)
    .delete(announces)
    .where(and(eq(announces.actor_id, actorId), eq(announces.post_id, postId)))
    .returning();
  return removed[0] ?? null;
}

export async function findAnnounce(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<AnnounceRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(announces)
      .where(
        and(eq(announces.actor_id, actorId), eq(announces.post_id, postId)),
      )
      .get()) ?? null
  );
}

/** Favourite counts for a page of posts, keyed by post id. */
export async function countFavouritesByPost(
  db: D1Database,
  postIds: string[],
): Promise<Map<string, number>> {
  return await countByPost(db, favourites, postIds);
}

export async function countAnnouncesByPost(
  db: D1Database,
  postIds: string[],
): Promise<Map<string, number>> {
  return await countByPost(db, announces, postIds);
}

async function countByPost(
  db: D1Database,
  table: typeof favourites | typeof announces,
  postIds: string[],
): Promise<Map<string, number>> {
  if (postIds.length === 0) return new Map();
  const rows = await orm(db)
    .select({ postId: table.post_id, total: count() })
    .from(table)
    .where(inArray(table.post_id, postIds))
    .groupBy(table.post_id);
  return new Map(rows.map((row) => [row.postId, row.total]));
}

/** Post ids the viewer has favourited, boosted, or bookmarked. */
export async function viewerStateForPosts(
  db: D1Database,
  viewerActorId: string | null,
  viewerUserId: string | null,
  postIds: string[],
): Promise<{
  favourited: Set<string>;
  reblogged: Set<string>;
  bookmarked: Set<string>;
}> {
  const [favourited, reblogged, bookmarked] = await Promise.all([
    viewerActorId == null
      ? Promise.resolve([])
      : orm(db)
          .select({ postId: favourites.post_id })
          .from(favourites)
          .where(
            and(
              eq(favourites.actor_id, viewerActorId),
              inArray(favourites.post_id, postIds),
            ),
          ),
    viewerActorId == null
      ? Promise.resolve([])
      : orm(db)
          .select({ postId: announces.post_id })
          .from(announces)
          .where(
            and(
              eq(announces.actor_id, viewerActorId),
              inArray(announces.post_id, postIds),
            ),
          ),
    viewerUserId == null
      ? Promise.resolve([])
      : orm(db)
          .select({ postId: bookmarks.post_id })
          .from(bookmarks)
          .where(
            and(
              eq(bookmarks.user_id, viewerUserId),
              inArray(bookmarks.post_id, postIds),
            ),
          ),
  ]);

  return {
    favourited: new Set(favourited.map((row) => row.postId)),
    reblogged: new Set(reblogged.map((row) => row.postId)),
    bookmarked: new Set(bookmarked.map((row) => row.postId)),
  };
}

/** Actor ids that favourited or boosted a post, most recent first. */
export async function listPostActors(
  db: D1Database,
  kind: "favourite" | "announce",
  postId: string,
  limit: number,
): Promise<string[]> {
  const table = kind === "favourite" ? favourites : announces;
  const rows = await orm(db)
    .select({ actorId: table.actor_id })
    .from(table)
    .where(eq(table.post_id, postId))
    .orderBy(desc(table.created_at))
    .limit(limit);
  return rows.map((row) => row.actorId);
}

export async function listFavouritePosts(
  db: D1Database,
  actorId: string,
  options: PageIds,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: favourites.post_id })
    .from(favourites)
    .where(
      and(
        eq(favourites.actor_id, actorId),
        ...idConditions(favourites.post_id, options),
      ),
    )
    .orderBy(desc(favourites.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

export async function addBookmark(
  db: D1Database,
  input: { userId: string; postId: string; createdAt: string },
): Promise<boolean> {
  const inserted = await orm(db)
    .insert(bookmarks)
    .values({
      user_id: input.userId,
      post_id: input.postId,
      created_at: input.createdAt,
    })
    .onConflictDoNothing({
      target: [bookmarks.user_id, bookmarks.post_id],
    })
    .returning({ postId: bookmarks.post_id });
  return inserted.length > 0;
}

export async function removeBookmark(
  db: D1Database,
  userId: string,
  postId: string,
): Promise<boolean> {
  const removed = await orm(db)
    .delete(bookmarks)
    .where(and(eq(bookmarks.user_id, userId), eq(bookmarks.post_id, postId)))
    .returning({ postId: bookmarks.post_id });
  return removed.length > 0;
}

export async function listBookmarkedPosts(
  db: D1Database,
  userId: string,
  options: PageIds,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: bookmarks.post_id })
    .from(bookmarks)
    .where(
      and(
        eq(bookmarks.user_id, userId),
        ...idConditions(bookmarks.post_id, options),
      ),
    )
    .orderBy(desc(bookmarks.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

export async function countBookmarks(db: D1Database, userId: string) {
  const row = await orm(db)
    .select({ total: count() })
    .from(bookmarks)
    .where(eq(bookmarks.user_id, userId))
    .get();
  return row?.total ?? 0;
}

/** Finds posts by id while preserving the requested order. */
export async function findPostsByIds(
  db: D1Database,
  ids: string[],
): Promise<Map<string, typeof posts.$inferSelect>> {
  if (ids.length === 0) return new Map();
  const rows = await orm(db).select().from(posts).where(inArray(posts.id, ids));
  return new Map(rows.map((row) => [row.id, row]));
}

export interface AnnounceWithPost {
  id: string;
  actor_id: string;
  post_id: string;
  uri: string;
  created_at: string;
}

/** Boosts by a set of actors, newest first, for the home timeline merge. */
export async function listAnnouncesByActors(
  db: D1Database,
  actorIds: string[],
  options: PageIds,
): Promise<AnnounceWithPost[]> {
  if (actorIds.length === 0) return [];
  const rows = await orm(db)
    .select({
      id: announces.id,
      actor_id: announces.actor_id,
      post_id: announces.post_id,
      uri: announces.uri,
      created_at: announces.created_at,
    })
    .from(announces)
    .where(
      and(
        inArray(announces.actor_id, actorIds),
        ...(options.maxId == null ? [] : [lt(announces.id, options.maxId)]),
        ...(options.sinceId == null ? [] : [gt(announces.id, options.sinceId)]),
      ),
    )
    .orderBy(desc(announces.id))
    .limit(options.limit);
  return rows;
}

/** Public boosts for local/global timelines. Targets must be public. */
export async function listPublicAnnounces(
  db: D1Database,
  options: PageIds & { localOnly?: boolean },
): Promise<AnnounceWithPost[]> {
  const rows = await orm(db)
    .select({
      id: announces.id,
      actor_id: announces.actor_id,
      post_id: announces.post_id,
      uri: announces.uri,
      created_at: announces.created_at,
    })
    .from(announces)
    .innerJoin(actors, eq(actors.id, announces.actor_id))
    .innerJoin(posts, eq(posts.id, announces.post_id))
    .where(
      and(
        isNull(posts.deleted_at),
        eq(posts.visibility, "public"),
        ...(options.localOnly ? [isNull(actors.domain)] : []),
        ...idConditions(announces.id, options),
      ),
    )
    .orderBy(desc(announces.id))
    .limit(options.limit);
  return rows;
}

/** Notes an actor boosted, newest first, as original post ids. */
export async function listAnnouncedPostIds(
  db: D1Database,
  actorId: string,
  options: PageIds,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: announces.post_id })
    .from(announces)
    .where(
      and(
        eq(announces.actor_id, actorId),
        ...(options.maxId == null
          ? []
          : [lt(announces.post_id, options.maxId)]),
        ...(options.sinceId == null
          ? []
          : [gt(announces.post_id, options.sinceId)]),
      ),
    )
    .orderBy(desc(announces.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

export async function listAnnouncesByPost(
  db: D1Database,
  postId: string,
  limit: number,
): Promise<AnnounceRecord[]> {
  return await orm(db)
    .select()
    .from(announces)
    .where(eq(announces.post_id, postId))
    .orderBy(desc(announces.id))
    .limit(limit);
}

export async function findFavouriteByUri(
  db: D1Database,
  uri: string,
): Promise<FavouriteRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(favourites)
      .where(eq(favourites.uri, uri))
      .get()) ?? null
  );
}

export async function findAnnounceByUri(
  db: D1Database,
  uri: string,
): Promise<AnnounceRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(announces)
      .where(eq(announces.uri, uri))
      .get()) ?? null
  );
}

export async function findAnnounceById(
  db: D1Database,
  id: string,
): Promise<AnnounceRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(announces)
      .where(eq(announces.id, id))
      .get()) ?? null
  );
}

export async function countAnnounces(db: D1Database): Promise<number> {
  const row = await orm(db).select({ total: count() }).from(announces).get();
  return row?.total ?? 0;
}
