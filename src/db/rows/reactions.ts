import type {
  ReactionRow,
  ReactionSummary,
} from "../tables/emoji-reactions.ts";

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
