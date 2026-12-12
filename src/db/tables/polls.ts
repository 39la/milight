// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, inArray } from "drizzle-orm";

import { orm } from "../client.ts";
import { poll_votes } from "../schema.ts";

export type PollVoteRecord = typeof poll_votes.$inferSelect;

export interface PollVoteSummary {
  /** Vote counts indexed by choice position. */
  counts: number[];
  /** Choices the viewer selected. */
  voted: Set<number>;
}

/** Vote counts and the viewer's selections for a page of notes. */
export async function loadPollVotes(
  db: D1Database,
  postIds: string[],
  viewerActorId: string | null,
): Promise<Map<string, PollVoteSummary>> {
  if (postIds.length === 0) return new Map();
  const rows = await orm(db)
    .select()
    .from(poll_votes)
    .where(inArray(poll_votes.post_id, postIds));
  const result = new Map<string, PollVoteSummary>();
  for (const row of rows) {
    const summary = result.get(row.post_id) ?? {
      counts: [],
      voted: new Set<number>(),
    };
    summary.counts[row.choice] = (summary.counts[row.choice] ?? 0) + 1;
    if (viewerActorId === row.actor_id) summary.voted.add(row.choice);
    result.set(row.post_id, summary);
  }
  return result;
}

export async function addPollVote(
  db: D1Database,
  postId: string,
  actorId: string,
  choice: number,
  createdAt: string,
): Promise<void> {
  await orm(db)
    .insert(poll_votes)
    .values({
      post_id: postId,
      actor_id: actorId,
      choice,
      created_at: createdAt,
    })
    .onConflictDoNothing({
      target: [poll_votes.post_id, poll_votes.actor_id, poll_votes.choice],
    });
}

export async function hasVoted(
  db: D1Database,
  postId: string,
  actorId: string,
): Promise<boolean> {
  const row = await orm(db)
    .select({ choice: poll_votes.choice })
    .from(poll_votes)
    .where(
      and(eq(poll_votes.post_id, postId), eq(poll_votes.actor_id, actorId)),
    )
    .get();
  return row != null;
}
