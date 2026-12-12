// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, count, eq, isNull } from "drizzle-orm";

import { orm } from "../client.ts";
import {
  achievements,
  follows,
  notifications,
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

/**
 * Loads achievements and passkeys for `/api/i` in one D1 batch.
 *
 * Login days are recorded by the sign-in endpoints, not by every `/api/i`.
 */
export async function loadMeExtras(
  db: D1Database,
  user: UserRecord,
  actorId?: string | null,
): Promise<MeExtras> {
  const client = orm(db);
  const selects = [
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
  ] as const;

  const pendingSelect =
    actorId == null
      ? null
      : client
          .select({ total: count() })
          .from(follows)
          .where(
            and(eq(follows.followee_id, actorId), eq(follows.state, "pending")),
          );
  const results = await client.batch(
    pendingSelect == null ? selects : [...selects, pendingSelect],
  );
  const achievementRows = results[0] as AchievementRecord[];
  const credentialRows = results[1] as CredentialRecord[];
  const unreadRows = results[2] as { total: number }[];
  const pendingRows = results[3] as { total: number }[] | undefined;
  return {
    achievements: achievementRows,
    credentials: credentialRows,
    loggedInDays: user.logged_in_dates.length,
    unreadNotificationsCount: unreadRows[0]?.total ?? 0,
    hasPendingReceivedFollowRequest: (pendingRows?.[0]?.total ?? 0) > 0,
  };
}
