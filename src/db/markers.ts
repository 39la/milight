import { and, eq, inArray } from "drizzle-orm";

import { orm } from "./client.ts";
import { markers } from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

export type MarkerRecord = typeof markers.$inferSelect;

export async function upsertMarker(
  db: D1Database,
  input: {
    userId: string;
    timeline: string;
    lastReadId: string;
    updatedAt: string;
  },
): Promise<MarkerRecord> {
  await orm(db)
    .insert(markers)
    .values(
      parseRow(insertSchemas.marker, {
        user_id: input.userId,
        timeline: input.timeline,
        last_read_id: input.lastReadId,
        updated_at: input.updatedAt,
      }),
    )
    .onConflictDoUpdate({
      target: [markers.user_id, markers.timeline],
      set: { last_read_id: input.lastReadId, updated_at: input.updatedAt },
    });
  return (await orm(db)
    .select()
    .from(markers)
    .where(
      and(
        eq(markers.user_id, input.userId),
        eq(markers.timeline, input.timeline),
      ),
    )
    .get()) as MarkerRecord;
}

export async function listMarkers(
  db: D1Database,
  userId: string,
  timelines: string[],
): Promise<MarkerRecord[]> {
  return await orm(db)
    .select()
    .from(markers)
    .where(
      and(
        eq(markers.user_id, userId),
        ...(timelines.length === 0
          ? []
          : [inArray(markers.timeline, timelines)]),
      ),
    );
}
