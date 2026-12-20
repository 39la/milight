// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, count, eq, inArray, isNull } from "drizzle-orm";

import { orm } from "../client.ts";
import {
  achievements,
  follows,
  notifications,
  posts,
  webauthn_credentials,
} from "../schema.ts";
import type { AchievementRecord } from "../tables/achievements.ts";
import type { CredentialRecord } from "../tables/passkeys.ts";
import type { UserRecord } from "../tables/users.ts";

export interface MeExtras {
  achievements: AchievementRecord[];
  credentials: CredentialRecord[];
  /** Distinct UTC days on which the account used the API. */
  loggedInDays: number;
  unreadNotificationsCount: number;
  hasPendingReceivedFollowRequest: boolean;
}

export interface MeSummary {
  counts: { followers: number; following: number; notes: number };
  extras: MeExtras;
}

/**
 * Loads `/api/i` counters, achievements, passkeys, and unread flags in one
 * D1 batch.
 *
 * Counts and extras used to be two separate batches (plus an unused latest
 * post lookup in the generic account stats loader). Both are independent
 * reads on the authenticated user, so a single batch saves a D1 round trip
 * on the endpoint clients call most often after startup.
 */
export async function loadMeSummary(
  db: D1Database,
  user: UserRecord,
  actorId: string,
): Promise<MeSummary> {
  const client = orm(db);
  const [
    followerRows,
    followingRows,
    noteRows,
    achievementsRows,
    credentialRows,
    unreadRows,
    pendingRows,
  ] = await client.batch([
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
    client
      .select({ total: count() })
      .from(posts)
      .where(
        and(
          eq(posts.actor_id, actorId),
          isNull(posts.deleted_at),
          inArray(posts.visibility, ["public", "unlisted"]),
        ),
      ),
    client
      .select({
        name: achievements.name,
        unlocked_at: achievements.unlocked_at,
      })
      .from(achievements)
      .where(eq(achievements.user_id, user.id)),
    client
      .select()
      .from(webauthn_credentials)
      .where(eq(webauthn_credentials.user_id, user.id)),
    client
      .select({ total: count() })
      .from(notifications)
      .where(
        and(eq(notifications.user_id, user.id), isNull(notifications.read_at)),
      ),
    client
      .select({ total: count() })
      .from(follows)
      .where(
        and(eq(follows.followee_id, actorId), eq(follows.state, "pending")),
      ),
  ]);
  return {
    counts: {
      followers: followerRows[0]?.total ?? 0,
      following: followingRows[0]?.total ?? 0,
      notes: noteRows[0]?.total ?? 0,
    },
    extras: {
      achievements: achievementsRows as AchievementRecord[],
      credentials: credentialRows as CredentialRecord[],
      loggedInDays: user.logged_in_dates.length,
      unreadNotificationsCount: unreadRows[0]?.total ?? 0,
      hasPendingReceivedFollowRequest: (pendingRows[0]?.total ?? 0) > 0,
    },
  };
}
