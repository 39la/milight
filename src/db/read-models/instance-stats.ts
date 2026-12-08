import {
  and,
  count,
  countDistinct,
  eq,
  inArray,
  isNotNull,
  isNull,
} from "drizzle-orm";

import { batch, orm } from "../client.ts";
import { actors, announces, posts, reactions, users } from "../schema.ts";

/**
 * Instance-wide counters for `/api/meta` and `/api/stats`.
 *
 * Each count used to be its own D1 round trip (seven in total). They are
 * independent, so they go through one `batch()`.
 */
export interface InstanceStats {
  users: number;
  notes: number;
  localNotes: number;
  domains: number;
  reactions: number;
  replies: number;
  renotes: number;
}

export async function loadInstanceStats(
  db: D1Database,
): Promise<InstanceStats> {
  const client = orm(db);
  const [
    userRows,
    noteRows,
    localNoteRows,
    domainRows,
    reactionRows,
    replyRows,
    renoteRows,
  ] = await batch(db, [
    client.select({ value: count() }).from(users),
    client
      .select({ value: count() })
      .from(posts)
      .where(
        and(
          isNull(posts.deleted_at),
          inArray(posts.visibility, ["public", "unlisted"]),
        ),
      ),
    client
      .select({ value: count() })
      .from(posts)
      .where(and(eq(posts.is_local, 1), isNull(posts.deleted_at))),
    client
      .select({ value: countDistinct(actors.domain) })
      .from(actors)
      .where(isNotNull(actors.domain)),
    client.select({ value: count() }).from(reactions),
    client
      .select({ value: count() })
      .from(posts)
      .where(and(isNotNull(posts.in_reply_to_id), isNull(posts.deleted_at))),
    client.select({ value: count() }).from(announces),
  ]);
  return {
    users: userRows[0]?.value ?? 0,
    notes: noteRows[0]?.value ?? 0,
    localNotes: localNoteRows[0]?.value ?? 0,
    domains: domainRows[0]?.value ?? 0,
    reactions: reactionRows[0]?.value ?? 0,
    replies: replyRows[0]?.value ?? 0,
    renotes: renoteRows[0]?.value ?? 0,
  };
}

let statsCache = new WeakMap<
  D1Database,
  { stats: InstanceStats; expiresAt: number }
>();
const STATS_TTL_MS = 30_000;

/**
 * Per-isolate cache for `/api/meta` and `/api/stats`.
 *
 * The counts scan whole tables and clients call `/api/meta` often. A short TTL
 * cuts Rows Read without a schema change. Staleness is bounded by 30 seconds.
 */
export function clearInstanceStatsCache(): void {
  // WeakMap has no clear(); tests create a new binding per file, but the
  // same isolate can reuse one. Dropping the cache is done by replacing it.
  statsCache = new WeakMap();
}

export async function loadInstanceStatsCached(
  db: D1Database,
): Promise<InstanceStats> {
  const now = Date.now();
  const cached = statsCache.get(db);
  if (cached != null && cached.expiresAt > now) return cached.stats;
  const stats = await loadInstanceStats(db);
  statsCache.set(db, { stats, expiresAt: now + STATS_TTL_MS });
  return stats;
}
