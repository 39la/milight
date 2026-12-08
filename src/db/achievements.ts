import { eq } from "drizzle-orm";

import { orm } from "./client.ts";
import { achievements } from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

/**
 * Claimed achievements. Claims are idempotent: the official client may retry
 * after a refresh, and the table's primary key preserves the first unlock time.
 */

export interface AchievementRecord {
  name: string;
  unlocked_at: string;
}

export async function listAchievements(
  db: D1Database,
  userId: string,
): Promise<AchievementRecord[]> {
  return await orm(db)
    .select({
      name: achievements.name,
      unlocked_at: achievements.unlocked_at,
    })
    .from(achievements)
    .where(eq(achievements.user_id, userId));
}

export async function claimAchievement(
  db: D1Database,
  userId: string,
  name: string,
  now = new Date(),
): Promise<void> {
  await orm(db)
    .insert(achievements)
    .values(
      parseRow(insertSchemas.achievement, {
        user_id: userId,
        name,
        unlocked_at: now.toISOString(),
      }),
    )
    .onConflictDoNothing({
      target: [achievements.user_id, achievements.name],
    });
}
