import { countFollowers, countFollowing } from "../db/follows.ts";
import { countPostsByActor, findLatestPostByActor } from "../db/posts.ts";

/**
 * Account-level counters shared by both facades. Mastodon and Misskey expose
 * the same three numbers with different names, so the query lives here and the
 * `api/` serializers only rename the fields.
 */

export interface AccountCounts {
  followers: number;
  following: number;
  statuses: number;
  lastStatusAt: string | null;
}

export const EMPTY_ACCOUNT_COUNTS: AccountCounts = {
  followers: 0,
  following: 0,
  statuses: 0,
  lastStatusAt: null,
};

export async function loadAccountCounts(
  db: D1Database,
  actorId: string,
): Promise<AccountCounts> {
  const [followers, following, statuses, latest] = await Promise.all([
    countFollowers(db, actorId),
    countFollowing(db, actorId),
    countPostsByActor(db, actorId),
    findLatestPostByActor(db, actorId),
  ]);
  return {
    followers,
    following,
    statuses,
    lastStatusAt: latest?.published_at ?? null,
  };
}

/** Misskey exposes the same counters under different names. */
export interface MisskeyCounts {
  followers: number;
  following: number;
  notes: number;
}

/** Timeline-embedded users skip counts to stay inside D1's query budget. */
export const EMPTY_MISSKEY_COUNTS: MisskeyCounts = {
  followers: 0,
  following: 0,
  notes: 0,
};

export async function loadMisskeyCounts(
  db: D1Database,
  actorId: string,
): Promise<MisskeyCounts> {
  const [followers, following, notes] = await Promise.all([
    countFollowers(db, actorId),
    countFollowing(db, actorId),
    countPostsByActor(db, actorId, true),
  ]);
  return { followers, following, notes };
}
