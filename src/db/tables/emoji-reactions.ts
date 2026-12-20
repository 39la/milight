import { and, asc, desc, eq, gt, inArray, lt } from "drizzle-orm";

import { batchRows, chunk, orm, type Database } from "../client.ts";
import { summarizeReactionRows } from "../rows/reactions.ts";
import { actors, reactions } from "../schema.ts";

/**
 * Misskey emoji reactions. One row per actor and note; a second reaction
 * replaces the first, matching Misskey's semantics.
 */

export type ReactionRecord = typeof reactions.$inferSelect;

type ReactionInsert = typeof reactions.$inferInsert;

export type NewReaction = Omit<
  ReactionInsert,
  "post_id" | "actor_id" | "created_at" | "uri"
> & {
  postId: string;
  actorId: string;
  createdAt: string;
  /** ActivityPub activity URI for outbound reactions. */
  uri?: string | null;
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
      uri: input.uri ?? null,
      created_at: input.createdAt,
    })
    .onConflictDoUpdate({
      target: [reactions.post_id, reactions.actor_id],
      set: {
        reaction: input.reaction,
        uri: input.uri ?? null,
        created_at: input.createdAt,
      },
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

export async function findReactionByUri(
  db: D1Database,
  uri: string,
): Promise<ReactionRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(reactions)
      .where(eq(reactions.uri, uri))
      .get()) ?? null
  );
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

/** Reaction counts plus the viewer's own reaction, for a page of notes. */
export async function summarizeReactions(
  db: D1Database,
  postIds: string[],
  viewerActorId: string | null,
): Promise<Map<string, ReactionSummary>> {
  if (postIds.length === 0) return new Map();
  const client = orm(db);
  const rows = await batchRows<ReactionRow>(
    db,
    chunk(postIds).map((part) => selectReactions(client, part)),
  );
  return summarizeReactionRows(rows.flat(), viewerActorId);
}

/** Domains of actors that reacted to these posts, for remote emoji lookup. */
export async function listReactionActorDomains(
  db: D1Database,
  postIds: string[],
): Promise<string[]> {
  if (postIds.length === 0) return [];
  const rows = await orm(db)
    .selectDistinct({ domain: actors.domain })
    .from(reactions)
    .innerJoin(actors, eq(actors.id, reactions.actor_id))
    .where(inArray(reactions.post_id, postIds));
  return rows.flatMap((row) => (row.domain == null ? [] : [row.domain]));
}

export async function listNoteReactions(
  db: D1Database,
  postId: string,
  options: {
    limit: number;
    maxId?: string;
    sinceId?: string;
    type?: string | null;
  },
): Promise<ReactionRecord[]> {
  return await orm(db)
    .select()
    .from(reactions)
    .where(
      and(
        eq(reactions.post_id, postId),
        ...(options.maxId == null ? [] : [lt(reactions.id, options.maxId)]),
        ...(options.sinceId == null ? [] : [gt(reactions.id, options.sinceId)]),
        ...(options.type == null ? [] : [eq(reactions.reaction, options.type)]),
      ),
    )
    .orderBy(
      options.sinceId != null && options.maxId == null
        ? asc(reactions.id)
        : desc(reactions.id),
    )
    .limit(options.limit);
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

/** A user's reactions in newest-first order, for `users/reactions`. */
export async function listReactionsByActor(
  db: D1Database,
  actorId: string,
  options: { limit: number; maxId?: string; sinceId?: string },
): Promise<ReactionRecord[]> {
  return await orm(db)
    .select()
    .from(reactions)
    .where(
      and(
        eq(reactions.actor_id, actorId),
        ...(options.maxId == null ? [] : [lt(reactions.id, options.maxId)]),
        ...(options.sinceId == null ? [] : [gt(reactions.id, options.sinceId)]),
      ),
    )
    .orderBy(desc(reactions.id))
    .limit(options.limit);
}
