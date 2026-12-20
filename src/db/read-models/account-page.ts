import { and, count, desc, eq, inArray, isNull, max } from "drizzle-orm";

import { batch, batchRows, chunk, orm } from "../client.ts";
import { follows, posts } from "../schema.ts";

/**
 * Account counters for a profile.
 *
 * Both facades need followers / following / statuses and the latest post.
 * They used to be four separate D1 round trips; D1 latency dominates, so they
 * go through one `batch()`.
 */
export interface AccountStats {
  followers: number;
  following: number;
  statuses: number;
  lastStatusAt: string | null;
}

export async function loadAccountStats(
  db: D1Database,
  actorId: string,
  options: { publicOnly?: boolean } = {},
): Promise<AccountStats> {
  const client = orm(db);
  const statusCondition = and(
    eq(posts.actor_id, actorId),
    isNull(posts.deleted_at),
    ...(options.publicOnly
      ? [inArray(posts.visibility, ["public", "unlisted"])]
      : []),
  );
  const statements = [
    client
      .select({ total: count() })
      .from(follows)
      .where(
        and(eq(follows.followee_id, actorId), eq(follows.state, "accepted")),
      ),
    client
      .select({ total: count() })
      .from(follows)
      .where(
        and(eq(follows.follower_id, actorId), eq(follows.state, "accepted")),
      ),
    client.select({ total: count() }).from(posts).where(statusCondition),
    client
      .select({ publishedAt: posts.published_at })
      .from(posts)
      .where(statusCondition)
      .orderBy(desc(posts.published_at), desc(posts.id))
      .limit(1),
  ];
  const [followers, following, statuses, latest] = (await batch(
    db,
    statements as [
      (typeof statements)[number],
      ...(typeof statements)[number][],
    ],
  )) as [
    Array<{ total: number }>,
    Array<{ total: number }>,
    Array<{ total: number }>,
    Array<{ publishedAt: string }>,
  ];
  return {
    followers: followers[0]?.total ?? 0,
    following: following[0]?.total ?? 0,
    statuses: statuses[0]?.total ?? 0,
    lastStatusAt: latest[0]?.publishedAt ?? null,
  };
}

/**
 * Batched counters for many actors (followers/following lists, boosts).
 * One batch for all chunks and all four aggregates.
 */
export async function loadAccountStatsForActors(
  db: D1Database,
  actorIds: string[],
  options: { publicOnly?: boolean; includeLatest?: boolean } = {},
): Promise<Map<string, AccountStats>> {
  const includeLatest = options.includeLatest ?? true;
  const out = new Map<string, AccountStats>();
  if (actorIds.length === 0) return out;
  const client = orm(db);
  const parts = chunk(actorIds);
  const queries = [];
  for (const part of parts) {
    const statusCondition = and(
      inArray(posts.actor_id, part),
      isNull(posts.deleted_at),
      ...(options.publicOnly
        ? [inArray(posts.visibility, ["public", "unlisted"])]
        : []),
    );
    queries.push(
      client
        .select({ actorId: follows.followee_id, total: count() })
        .from(follows)
        .where(
          and(
            inArray(follows.followee_id, part),
            eq(follows.state, "accepted"),
          ),
        )
        .groupBy(follows.followee_id),
      client
        .select({ actorId: follows.follower_id, total: count() })
        .from(follows)
        .where(
          and(
            inArray(follows.follower_id, part),
            eq(follows.state, "accepted"),
          ),
        )
        .groupBy(follows.follower_id),
      client
        .select({ actorId: posts.actor_id, total: count() })
        .from(posts)
        .where(statusCondition)
        .groupBy(posts.actor_id),
    );
    if (includeLatest) {
      queries.push(
        client
          .select({
            actorId: posts.actor_id,
            publishedAt: max(posts.published_at),
          })
          .from(posts)
          .where(statusCondition)
          .groupBy(posts.actor_id),
      );
    }
  }
  const stride = includeLatest ? 4 : 3;
  const rows = await batchRows<Record<string, unknown>>(db, queries);
  for (let partIndex = 0; partIndex < parts.length; partIndex++) {
    const part = parts[partIndex]!;
    const base = partIndex * stride;
    const followers = rows[base] ?? [];
    const following = rows[base + 1] ?? [];
    const statuses = rows[base + 2] ?? [];
    const latest = includeLatest ? (rows[base + 3] ?? []) : [];
    const followersByActor = new Map(
      (followers as Array<{ actorId: string; total: number }>).map((row) => [
        row.actorId,
        row.total,
      ]),
    );
    const followingByActor = new Map(
      (following as Array<{ actorId: string; total: number }>).map((row) => [
        row.actorId,
        row.total,
      ]),
    );
    const statusesByActor = new Map(
      (statuses as Array<{ actorId: string; total: number }>).map((row) => [
        row.actorId,
        row.total,
      ]),
    );
    const latestByActor = new Map(
      (latest as Array<{ actorId: string; publishedAt: string | null }>).map(
        (row) => [row.actorId, row.publishedAt],
      ),
    );
    for (const actorId of part) {
      out.set(actorId, {
        followers: followersByActor.get(actorId) ?? 0,
        following: followingByActor.get(actorId) ?? 0,
        statuses: statusesByActor.get(actorId) ?? 0,
        lastStatusAt: latestByActor.get(actorId) ?? null,
      });
    }
  }
  return out;
}
