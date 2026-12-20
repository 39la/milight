import {
  and,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  like,
  lt,
  sql,
} from "drizzle-orm";

import { batch, orm, type Database } from "../client.ts";
import { post_tags, posts } from "../schema.ts";

/**
 * Hashtag indexing. Tags are lowercased without the leading `#`, extracted
 * from the plain-text source when a local post is created.
 */
export async function insertPostTags(
  db: D1Database,
  postId: string,
  tags: string[],
): Promise<void> {
  if (tags.length === 0) return;
  await orm(db)
    .insert(post_tags)
    .values(tags.map((tag) => ({ post_id: postId, tag })))
    .onConflictDoNothing({
      target: [post_tags.post_id, post_tags.tag],
    });
}

export type PostTagRow = typeof post_tags.$inferSelect;

/** Query builder for a page of posts; use it inside `batch()`. */
export function selectPostTags(client: Database, postIds: string[]) {
  return client
    .select()
    .from(post_tags)
    .where(inArray(post_tags.post_id, postIds));
}

export async function deletePostTags(
  db: D1Database,
  postId: string,
): Promise<void> {
  await orm(db).delete(post_tags).where(eq(post_tags.post_id, postId));
}

export async function listPostIdsByTag(
  db: D1Database,
  tag: string,
  options: { limit: number; maxId?: string; sinceId?: string },
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: post_tags.post_id })
    .from(post_tags)
    .innerJoin(posts, eq(posts.id, post_tags.post_id))
    .where(
      and(
        eq(post_tags.tag, tag.toLowerCase()),
        isNull(posts.deleted_at),
        inArray(posts.visibility, ["public", "unlisted"]),
        ...(options.maxId == null ? [] : [lt(posts.id, options.maxId)]),
        ...(options.sinceId == null ? [] : [gt(posts.id, options.sinceId)]),
      ),
    )
    .orderBy(desc(post_tags.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

/** Posts that contain every tag in a group (OR across groups). */
export async function listPostIdsByTagQuery(
  db: D1Database,
  groups: string[][],
  options: { limit: number; maxId?: string; sinceId?: string },
): Promise<string[]> {
  const found = new Set<string>();
  for (const group of groups) {
    const tags = [...new Set(group.map((tag) => tag.toLowerCase()))];
    if (tags.length === 0) continue;
    const rows = await orm(db)
      .select({ postId: post_tags.post_id })
      .from(post_tags)
      .innerJoin(posts, eq(posts.id, post_tags.post_id))
      .where(
        and(
          inArray(post_tags.tag, tags),
          isNull(posts.deleted_at),
          inArray(posts.visibility, ["public", "unlisted"]),
          ...(options.maxId == null ? [] : [lt(posts.id, options.maxId)]),
          ...(options.sinceId == null ? [] : [gt(posts.id, options.sinceId)]),
        ),
      )
      .groupBy(post_tags.post_id)
      .having(sql`count(distinct ${post_tags.tag}) = ${tags.length}`)
      .limit(options.limit);
    for (const row of rows) found.add(row.postId);
  }
  return [...found].sort((a, b) => b.localeCompare(a)).slice(0, options.limit);
}

export function extractTags(source: string): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    const tag = match[1]?.toLowerCase();
    if (tag != null && tag !== "") found.add(tag);
  }
  return [...found];
}

export interface TagTrend {
  tag: string;
  count: number;
  usersCount: number;
  /** Notes per day for the last 10 days, oldest first. */
  chart: number[];
}

/** Most used tags with a real 10-day series, for `hashtags/trend`. */
export async function listTrendingTags(
  db: D1Database,
  limit: number,
): Promise<TagTrend[]> {
  const top = await orm(db)
    .select({ tag: post_tags.tag, total: count() })
    .from(post_tags)
    .groupBy(post_tags.tag)
    .orderBy(desc(count()))
    .limit(limit);
  if (top.length === 0) return [];

  const tags = top.map((row) => row.tag);
  const days = 10;
  const start = new Date(Date.now() - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const day = sql<string>`substr(${posts.published_at}, 1, 10)`;

  const [daily, users] = await batch(db, [
    orm(db)
      .select({ tag: post_tags.tag, day, total: count() })
      .from(post_tags)
      .innerJoin(posts, eq(posts.id, post_tags.post_id))
      .where(
        and(
          inArray(post_tags.tag, tags),
          isNull(posts.deleted_at),
          sql`${day} >= ${start}`,
        ),
      )
      .groupBy(post_tags.tag, day),
    orm(db)
      .select({ tag: post_tags.tag, users: countDistinct(posts.actor_id) })
      .from(post_tags)
      .innerJoin(posts, eq(posts.id, post_tags.post_id))
      .where(and(inArray(post_tags.tag, tags), isNull(posts.deleted_at)))
      .groupBy(post_tags.tag),
  ]);

  const dates = Array.from({ length: days }, (_, index) =>
    new Date(Date.now() - (days - 1 - index) * 86_400_000)
      .toISOString()
      .slice(0, 10),
  );
  const byTagDay = new Map<string, number>();
  for (const row of daily) {
    byTagDay.set(`${row.tag}/${row.day}`, row.total);
  }
  const usersByTag = new Map(users.map((row) => [row.tag, row.users]));

  return top.map((row) => ({
    tag: row.tag,
    count: row.total,
    usersCount: usersByTag.get(row.tag) ?? 0,
    chart: dates.map((date) => byTagDay.get(`${row.tag}/${date}`) ?? 0),
  }));
}

const TRENDING_TAGS_TTL_MS = 20_000;

interface TrendingCacheEntry {
  expiresAt: number;
  value: TagTrend[];
}

let trendingCache = new WeakMap<D1Database, Map<number, TrendingCacheEntry>>();

/** Drops cached hashtag trends (tests reset the database between cases). */
export function clearTrendingTagsCache(): void {
  trendingCache = new WeakMap();
}

/**
 * Short-lived isolate cache for the public hashtag trend read model.
 *
 * Clients poll `hashtags/trend` and `hashtags/list` frequently; the top-tag,
 * daily-series, and distinct-author aggregates scan `post_tags` and `posts`.
 * A 20-second TTL bounds staleness while avoiding repeated scans.
 */
export async function listTrendingTagsCached(
  db: D1Database,
  limit: number,
): Promise<TagTrend[]> {
  const now = Date.now();
  let byLimit = trendingCache.get(db);
  if (byLimit == null) {
    byLimit = new Map();
    trendingCache.set(db, byLimit);
  }
  const cached = byLimit.get(limit);
  if (cached != null && cached.expiresAt > now) return cached.value;

  const value = await listTrendingTags(db, limit);
  if (byLimit.size >= 16) {
    const oldest = byLimit.keys().next().value;
    if (oldest != null) byLimit.delete(oldest);
  }
  byLimit.set(limit, { value, expiresAt: now + TRENDING_TAGS_TTL_MS });
  return value;
}

export async function searchTags(
  db: D1Database,
  query: string,
  limit: number,
  offset = 0,
): Promise<string[]> {
  const escaped = query.toLowerCase().replace(/[\\%_]/g, (char) => `\\${char}`);
  const rows = await orm(db)
    .select({ tag: post_tags.tag, total: count() })
    .from(post_tags)
    .where(like(post_tags.tag, `${escaped}%`))
    .groupBy(post_tags.tag)
    .orderBy(desc(count()))
    .limit(limit)
    .offset(offset);
  return rows.map((row) => row.tag);
}

export async function countTag(db: D1Database, tag: string): Promise<number> {
  const row = await orm(db)
    .select({ total: count() })
    .from(post_tags)
    .where(eq(post_tags.tag, tag.toLowerCase()))
    .get();
  return row?.total ?? 0;
}

/** Distinct authors who used the tag. */
export async function countTagUsers(
  db: D1Database,
  tag: string,
): Promise<number> {
  const row = await orm(db)
    .select({ users: countDistinct(posts.actor_id) })
    .from(post_tags)
    .innerJoin(posts, eq(posts.id, post_tags.post_id))
    .where(and(eq(post_tags.tag, tag.toLowerCase()), isNull(posts.deleted_at)))
    .get();
  return row?.users ?? 0;
}
