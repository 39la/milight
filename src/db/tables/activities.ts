import { eq } from "drizzle-orm";

import { orm } from "../client.ts";
import { activities } from "../schema.ts";

export type NewActivity = typeof activities.$inferInsert;

/**
 * Records an activity. Duplicate deliveries are ignored because the URI is
 * unique; Fedify may retry an inbox request.
 */
export async function insertActivity(
  db: D1Database,
  activity: NewActivity,
): Promise<void> {
  await orm(db)
    .insert(activities)
    .values(activity)
    .onConflictDoNothing({ target: activities.uri });
}

export type ActivityRecord = typeof activities.$inferSelect;

export async function findActivityById(
  db: D1Database,
  id: string,
): Promise<ActivityRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(activities)
      .where(eq(activities.id, id))
      .get()) ?? null
  );
}
