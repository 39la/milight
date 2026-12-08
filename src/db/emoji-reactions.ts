import { and, desc, eq, gt, inArray, lt } from "drizzle-orm";

import { orm, type Database } from "./client.ts";
import { reactions } from "./schema.ts";

/**
 * Misskey emoji reactions. One row per actor and note; a second reaction
 * replaces the first, matching Misskey's semantics.
 */

export type ReactionRecord = typeof reactions.$inferSelect;

type ReactionInsert = typeof reactions.$inferInsert;

export type NewReaction = Omit<
  ReactionInsert,
  "post_id" | "actor_id" | "created_at"
> & {
  postId: string;
  actorId: string;
  createdAt: string;
};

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

export interface ReactionRow {
  postId: string;
  reaction: string;
  actorId: string;
}

/** Query builder for a page of posts; use it inside `batch()`. */
export function selectReactions(client: Database, postIds: string[]) {
  return client
    .select({
      postId: reactions.post_id,
      reaction: reactions.reaction,
      actorId: reactions.actor_id,
    })
    .from(reactions)
    .where(inArray(reactions.post_id, postIds));
}

/** Groups reaction rows into per-note summaries. */
export function summarizeReactionRows(
  rows: ReactionRow[],
  viewerActorId: string | null,
): Map<string, ReactionSummary> {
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

/** Reaction counts plus the viewer's own reaction, for a page of notes. */
export async function summarizeReactions(
  db: D1Database,
  postIds: string[],
  viewerActorId: string | null,
): Promise<Map<string, ReactionSummary>> {
  if (postIds.length === 0) return new Map();
  const rows = await selectReactions(orm(db), postIds);
  return summarizeReactionRows(rows, viewerActorId);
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
