// SPDX-License-Identifier: AGPL-3.0-or-later

import { eq } from "drizzle-orm";

import { orm } from "../client.ts";
import { achievements, webauthn_credentials } from "../schema.ts";
import type { AchievementRecord } from "../tables/achievements.ts";
import type { CredentialRecord } from "../tables/passkeys.ts";
import type { UserRecord } from "../tables/users.ts";

export interface MeExtras {
  achievements: AchievementRecord[];
  credentials: CredentialRecord[];
  /** Distinct UTC days on which the account used the API. */
  loggedInDays: number;
}

/**
 * Loads achievements and passkeys for `/api/i` in one D1 batch.
 *
 * Login days are recorded by the sign-in endpoints, not by every `/api/i`.
 */
export async function loadMeExtras(
  db: D1Database,
  user: UserRecord,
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
  ] as const;

  const [achievementRows, credentialRows] = (await client.batch(selects)) as [
    AchievementRecord[],
    CredentialRecord[],
  ];
  return {
    achievements: achievementRows,
    credentials: credentialRows,
    loggedInDays: user.logged_in_dates.length,
  };
}
