import { and, count, desc, eq, gt, inArray, lt } from "drizzle-orm";

import { orm } from "./client.ts";
import { reactions } from "./schema.ts";

/**
 * Misskey emoji reactions. One row per actor and note; a second reaction
 * replaces the first, matching Misskey's semantics.
 */

export type ReactionRecord = typeof reactions.$inferSelect;

export interface NewReaction {
  id: string;
  postId: string;
  actorId: string;
  reaction: string;
  createdAt: string;
}

export async function setReaction(
  db: D1Database,
  input: NewReaction,
): Promise<void> {
  await orm(db)
    .insert(reactions)
    .values({
      id: input.id,
      post_id: input.postId,
      actor_id: input.actorId,
      reaction: input.reaction,
      created_at: input.createdAt,
    })
    .onConflictDoUpdate({
      target: [reactions.post_id, reactions.actor_id],
      set: { reaction: input.reaction, created_at: input.createdAt },
    });
}

export async function deleteReaction(
  db: D1Database,
  postId: string,
  actorId: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(reactions)
    .where(and(eq(reactions.post_id, postId), eq(reactions.actor_id, actorId)))
    .returning({ id: reactions.id });
  return deleted.length > 0;
}

export async function findReaction(
  db: D1Database,
  postId: string,
  actorId: string,
): Promise<ReactionRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(reactions)
      .where(
        and(eq(reactions.post_id, postId), eq(reactions.actor_id, actorId)),
      )
      .get()) ?? null
  );
}

export interface ReactionSummary {
  count: number;
  byEmoji: Record<string, number>;
  myReaction: string | null;
}

/** Reaction counts plus the viewer's own reaction, for a page of notes. */
export async function summarizeReactions(
  db: D1Database,
  postIds: string[],
  viewerActorId: string | null,
): Promise<Map<string, ReactionSummary>> {
  if (postIds.length === 0) return new Map();
  const rows = await orm(db)
    .select({
      postId: reactions.post_id,
      reaction: reactions.reaction,
      actorId: reactions.actor_id,
    })
    .from(reactions)
    .where(inArray(reactions.post_id, postIds));

  const out = new Map<string, ReactionSummary>();
  for (const row of rows) {
    const summary =
      out.get(row.postId) ??
      ({ count: 0, byEmoji: {}, myReaction: null } satisfies ReactionSummary);
    summary.count += 1;
    summary.byEmoji[row.reaction] = (summary.byEmoji[row.reaction] ?? 0) + 1;
    if (viewerActorId != null && row.actorId === viewerActorId) {
      summary.myReaction = row.reaction;
    }
    out.set(row.postId, summary);
  }
  return out;
}

export async function listNoteReactions(
  db: D1Database,
  postId: string,
  limit: number,
): Promise<ReactionRecord[]> {
  return await orm(db)
    .select()
    .from(reactions)
    .where(eq(reactions.post_id, postId))
    .orderBy(desc(reactions.created_at))
    .limit(limit);
}

export async function listReactedPostIds(
  db: D1Database,
  actorId: string,
  options: { limit: number; maxId?: string; sinceId?: string },
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: reactions.post_id })
    .from(reactions)
    .where(
      and(
        eq(reactions.actor_id, actorId),
        ...(options.maxId == null
          ? []
          : [lt(reactions.post_id, options.maxId)]),
        ...(options.sinceId == null
          ? []
          : [gt(reactions.post_id, options.sinceId)]),
      ),
    )
    .orderBy(desc(reactions.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

export async function countReactions(db: D1Database): Promise<number> {
  const row = await orm(db).select({ total: count() }).from(reactions).get();
  return row?.total ?? 0;
}
