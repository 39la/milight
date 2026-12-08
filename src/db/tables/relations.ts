import { and, desc, eq } from "drizzle-orm";

import { orm } from "../client.ts";
import { blocks, mutes } from "../schema.ts";

export async function addRelation(
  db: D1Database,
  kind: "block" | "mute",
  input: { userId: string; actorId: string; createdAt: string },
): Promise<void> {
  const table = kind === "block" ? blocks : mutes;
  await orm(db)
    .insert(table)
    .values({
      user_id: input.userId,
      actor_id: input.actorId,
      created_at: input.createdAt,
    })
    .onConflictDoNothing({
      target: [table.user_id, table.actor_id],
    });
}

export async function removeRelation(
  db: D1Database,
  kind: "block" | "mute",
  userId: string,
  actorId: string,
): Promise<boolean> {
  const table = kind === "block" ? blocks : mutes;
  const removed = await orm(db)
    .delete(table)
    .where(and(eq(table.user_id, userId), eq(table.actor_id, actorId)))
    .returning({ actorId: table.actor_id });
  return removed.length > 0;
}

export async function listRelationActorIds(
  db: D1Database,
  kind: "block" | "mute",
  userId: string,
  limit: number,
): Promise<string[]> {
  const table = kind === "block" ? blocks : mutes;
  const rows = await orm(db)
    .select({ actorId: table.actor_id })
    .from(table)
    .where(eq(table.user_id, userId))
    .orderBy(desc(table.created_at))
    .limit(limit);
  return rows.map((row) => row.actorId);
}

export async function hasRelation(
  db: D1Database,
  kind: "block" | "mute",
  userId: string,
  actorId: string,
): Promise<boolean> {
  const table = kind === "block" ? blocks : mutes;
  const row = await orm(db)
    .select({ actorId: table.actor_id })
    .from(table)
    .where(and(eq(table.user_id, userId), eq(table.actor_id, actorId)))
    .get();
  return row != null;
}
