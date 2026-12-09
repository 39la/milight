import { eq } from "drizzle-orm";

import {
  isAchievementName,
  type AchievementName,
} from "../../domain/achievements.ts";
import { orm } from "../client.ts";
import { achievements } from "../schema.ts";

/**
 * Claimed achievements. Claims are idempotent: the official client may retry
 * after a refresh, and the table's primary key preserves the first unlock time.
 */

export interface AchievementRecord {
  name: AchievementName;
  unlocked_at: string;
}

export async function listAchievements(
  db: D1Database,
  userId: string,
): Promise<AchievementRecord[]> {
  const rows = await orm(db)
    .select({
      name: achievements.name,
      unlocked_at: achievements.unlocked_at,
    })
    .from(achievements)
    .where(eq(achievements.user_id, userId));
  return rows.flatMap((row) =>
    isAchievementName(row.name)
      ? [{ name: row.name, unlocked_at: row.unlocked_at }]
      : [],
  );
}

export async function claimAchievement(
  db: D1Database,
  userId: string,
  name: AchievementName,
  now = new Date(),
): Promise<void> {
  await orm(db)
    .insert(achievements)
    .values({
      user_id: userId,
      name,
      unlocked_at: now.toISOString(),
    })
    .onConflictDoNothing({
      target: [achievements.user_id, achievements.name],
    });
}
