import { and, count, eq, isNull, sql } from "drizzle-orm";

import { batch, orm } from "../client.ts";
import { actors, announces, follows, posts } from "../schema.ts";

/**
 * Profile activity charts (`charts/user/*`).
 *
 * Only daily spans are implemented; the official profile asks for `day`.
 * `withFile` is always zero because media is not implemented.
 */

export interface NoteChart {
  normal: number[];
  reply: number[];
  renote: number[];
  withFile: number[];
}

function datesSince(days: number): string[] {
  return Array.from({ length: days }, (_, index) =>
    new Date(Date.now() - (days - 1 - index) * 86_400_000)
      .toISOString()
      .slice(0, 10),
  );
}

const USER_CHART_TTL_MS = 20_000;

interface ChartCacheEntry {
  expiresAt: number;
  value: unknown;
}

let userChartCache = new WeakMap<D1Database, Map<string, ChartCacheEntry>>();

/** Drops cached profile charts (tests reset the database between cases). */
export function clearUserChartsCache(): void {
  userChartCache = new WeakMap();
}

async function cachedChart<T>(
  db: D1Database,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  let byKey = userChartCache.get(db);
  if (byKey == null) {
    byKey = new Map();
    userChartCache.set(db, byKey);
  }
  const cached = byKey.get(key);
  if (cached != null && cached.expiresAt > now) return cached.value as T;
  const value = await load();
  if (byKey.size >= 32) {
    const oldest = byKey.keys().next().value;
    if (oldest != null) byKey.delete(oldest);
  }
  byKey.set(key, { value, expiresAt: now + USER_CHART_TTL_MS });
  return value;
}

/** Cached wrapper for the profile note-activity chart. */
export async function loadUserNoteChartCached(
  db: D1Database,
  actorId: string,
  days: number,
): Promise<NoteChart> {
  return await cachedChart(db, `notes:${actorId}:${days}`, () =>
    loadUserNoteChart(db, actorId, days),
  );
}

/** Cached wrapper for the profile follow-activity chart. */
export async function loadUserFollowingChartCached(
  db: D1Database,
  actorId: string,
  days: number,
): Promise<FollowingChart> {
  return await cachedChart(db, `following:${actorId}:${days}`, () =>
    loadUserFollowingChart(db, actorId, days),
  );
}

export async function loadUserNoteChart(
  db: D1Database,
  actorId: string,
  days: number,
): Promise<NoteChart> {
  const dates = datesSince(days);
  const start = dates[0] ?? "";
  const day = sql<string>`substr(${posts.published_at}, 1, 10)`;

  const renoteDay = sql<string>`substr(${announces.created_at}, 1, 10)`;
  const [noteRows, announceRows] = await batch(db, [
    orm(db)
      .select({
        day,
        total: count(),
        replies: sql<number>`sum(case when ${posts.in_reply_to_id} is not null then 1 else 0 end)`,
        renotes: sql<number>`sum(case when ${posts.renote_id} is not null then 1 else 0 end)`,
      })
      .from(posts)
      .where(
        and(
          eq(posts.actor_id, actorId),
          isNull(posts.deleted_at),
          sql`${day} >= ${start}`,
        ),
      )
      .groupBy(day),
    orm(db)
      .select({ day: renoteDay, total: count() })
      .from(announces)
      .where(
        and(eq(announces.actor_id, actorId), sql`${renoteDay} >= ${start}`),
      )
      .groupBy(renoteDay),
  ]);

  const byDay = new Map(
    noteRows.map((row) => [
      row.day,
      {
        total: row.total,
        replies: Number(row.replies ?? 0),
        renotes: Number(row.renotes ?? 0),
      },
    ]),
  );
  for (const row of announceRows) {
    const entry = byDay.get(row.day) ?? { total: 0, replies: 0, renotes: 0 };
    entry.renotes += row.total;
    entry.total += row.total;
    byDay.set(row.day, entry);
  }

  return {
    normal: dates.map((date) => {
      const entry = byDay.get(date);
      return entry == null
        ? 0
        : Math.max(0, entry.total - entry.replies - entry.renotes);
    }),
    reply: dates.map((date) => byDay.get(date)?.replies ?? 0),
    renote: dates.map((date) => byDay.get(date)?.renotes ?? 0),
    withFile: dates.map(() => 0),
  };
}

export interface FollowingChart {
  local: {
    followings: { inc: number[]; dec: number[] };
    followers: { inc: number[]; dec: number[] };
  };
  remote: {
    followings: { inc: number[]; dec: number[] };
    followers: { inc: number[]; dec: number[] };
  };
}

const ZERO_DEC = (length: number) => Array.from({ length }, () => 0);

export async function loadUserFollowingChart(
  db: D1Database,
  actorId: string,
  days: number,
): Promise<FollowingChart> {
  const dates = datesSince(days);
  const start = dates[0] ?? "";
  const followDay = sql<string>`substr(${follows.created_at}, 1, 10)`;
  const local = sql<number>`sum(case when ${actors.domain} is null then 1 else 0 end)`;
  const remote = sql<number>`sum(case when ${actors.domain} is not null then 1 else 0 end)`;

  const [followingRows, followerRows] = await batch(db, [
    orm(db)
      .select({ day: followDay, local, remote })
      .from(follows)
      .innerJoin(actors, eq(actors.id, follows.followee_id))
      .where(
        and(eq(follows.follower_id, actorId), sql`${followDay} >= ${start}`),
      )
      .groupBy(followDay),
    orm(db)
      .select({ day: followDay, local, remote })
      .from(follows)
      .innerJoin(actors, eq(actors.id, follows.follower_id))
      .where(
        and(eq(follows.followee_id, actorId), sql`${followDay} >= ${start}`),
      )
      .groupBy(followDay),
  ]);

  const followingByDay = new Map(
    followingRows.map((row) => [
      row.day,
      { local: Number(row.local ?? 0), remote: Number(row.remote ?? 0) },
    ]),
  );
  const followerByDay = new Map(
    followerRows.map((row) => [
      row.day,
      { local: Number(row.local ?? 0), remote: Number(row.remote ?? 0) },
    ]),
  );

  const series = (
    byDay: Map<string, { local: number; remote: number }>,
    key: "local" | "remote",
  ) => dates.map((date) => byDay.get(date)?.[key] ?? 0);

  return {
    local: {
      followings: {
        inc: series(followingByDay, "local"),
        dec: ZERO_DEC(days),
      },
      followers: {
        inc: series(followerByDay, "local"),
        dec: ZERO_DEC(days),
      },
    },
    remote: {
      followings: {
        inc: series(followingByDay, "remote"),
        dec: ZERO_DEC(days),
      },
      followers: {
        inc: series(followerByDay, "remote"),
        dec: ZERO_DEC(days),
      },
    },
  };
}
