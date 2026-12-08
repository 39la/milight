import { and, count, desc, eq, inArray, isNull } from "drizzle-orm";

import { batch, orm } from "../client.ts";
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
