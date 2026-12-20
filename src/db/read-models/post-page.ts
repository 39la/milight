import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { ActorRecord } from "../tables/actors.ts";
import { batch, chunk, orm } from "../client.ts";
import type { FileRecord } from "../tables/files.ts";
import type { PostFileRow } from "../tables/files.ts";
import { selectPostFiles } from "../tables/files.ts";
import { groupPostFiles } from "../rows/files.ts";
import type {
  ReactionRow,
  ReactionSummary,
} from "../tables/emoji-reactions.ts";
import { selectReactions } from "../tables/emoji-reactions.ts";
import { summarizeReactionRows } from "../rows/reactions.ts";
import type { PostEngagementCounts } from "./engagement.ts";
import type { PostTagRow } from "../tables/tags.ts";
import { selectPostTags } from "../tables/tags.ts";
import { groupPostTags } from "../rows/tags.ts";
import { actors, announces, bookmarks, favourites, posts } from "../schema.ts";
import type { PostRecord } from "../tables/posts.ts";

/**
 * Loads everything a page of posts needs for `loadPostViews`.
 *
 * The page render used to issue up to ten D1 round trips (actors, counts,
 * viewer state, tags, reactions, files, parents, renotes). D1 latency is
 * dominated by the round trip rather than SQL execution, so all independent
 * reads go through one `db.batch()`.
 */

export interface PostViewRelationsInput {
  postIds: string[];
  actorIds: string[];
  parentIds: string[];
  renoteIds: string[];
  viewerActorId: string | null;
  viewerUserId: string | null;
}

export interface PostViewViewerState {
  favourited: Set<string>;
  reblogged: Set<string>;
  bookmarked: Set<string>;
}

export interface PostViewRelations {
  actors: ActorRecord[];
  parents: Map<string, PostRecord>;
  renotes: Map<string, PostRecord>;
  engagement: PostEngagementCounts;
  viewerState: PostViewViewerState;
  tags: Map<string, string[]>;
  reactions: Map<string, ReactionSummary>;
  files: Map<string, FileRecord[]>;
}

function emptyRelations(): PostViewRelations {
  return {
    actors: [],
    parents: new Map(),
    renotes: new Map(),
    engagement: {
      favourites: new Map(),
      announces: new Map(),
      replies: new Map(),
    },
    viewerState: {
      favourited: new Set(),
      reblogged: new Set(),
      bookmarked: new Set(),
    },
    tags: new Map(),
    reactions: new Map(),
    files: new Map(),
  };
}

/** Chains Drizzle select builders (same result shape) with UNION ALL. */
function unionAll(queries: unknown[]): unknown {
  const [first, ...rest] = queries;
  if (first == null) throw new Error("unionAll requires at least one query");
  let merged: unknown = first;
  for (const query of rest) {
    merged = (merged as { unionAll: (other: unknown) => unknown }).unionAll(
      query,
    );
  }
  return merged;
}

export async function loadPostViewRelations(
  db: D1Database,
  input: PostViewRelationsInput,
): Promise<PostViewRelations> {
  const { postIds, actorIds, parentIds, renoteIds } = input;
  if (postIds.length === 0) return emptyRelations();

  const client = orm(db);
  const out = emptyRelations();
  const statements: unknown[] = [];
  const apply: Array<(rows: unknown[]) => void> = [];

  function add(query: unknown, mapper: (rows: unknown[]) => void): void {
    statements.push(query);
    apply.push(mapper);
  }

  const addPostChunks = (
    build: (part: string[]) => unknown,
    mapper: (rows: unknown[]) => void,
  ): void => {
    for (const part of chunk(postIds)) add(build(part), mapper);
  };

  for (const part of chunk(actorIds)) {
    if (part.length === 0) continue;
    add(
      client.select().from(actors).where(inArray(actors.id, part)),
      (rows) => {
        out.actors.push(...(rows as ActorRecord[]));
      },
    );
  }

  for (const part of chunk(parentIds)) {
    if (part.length === 0) continue;
    add(client.select().from(posts).where(inArray(posts.id, part)), (rows) => {
      for (const row of rows as PostRecord[]) out.parents.set(row.id, row);
    });
  }

  for (const part of chunk(renoteIds)) {
    if (part.length === 0) continue;
    add(client.select().from(posts).where(inArray(posts.id, part)), (rows) => {
      for (const row of rows as PostRecord[]) out.renotes.set(row.id, row);
    });
  }

  // Counts for favourites, announces, and replies share one UNION ALL query
  // per chunk instead of building and issuing three separate Drizzle queries.
  for (const part of chunk(postIds)) {
    const favouriteCounts = client
      .select({
        kind: sql<string>`'favourites'`.as("kind"),
        postId: sql<string | null>`${favourites.post_id}`.as("postId"),
        total: sql<number>`count(*)`.as("total"),
      })
      .from(favourites)
      .where(inArray(favourites.post_id, part))
      .groupBy(favourites.post_id);
    const announceCounts = client
      .select({
        kind: sql<string>`'announces'`.as("kind"),
        postId: sql<string | null>`${announces.post_id}`.as("postId"),
        total: sql<number>`count(*)`.as("total"),
      })
      .from(announces)
      .where(inArray(announces.post_id, part))
      .groupBy(announces.post_id);
    const replyCounts = client
      .select({
        kind: sql<string>`'replies'`.as("kind"),
        postId: sql<string | null>`${posts.in_reply_to_id}`.as("postId"),
        total: sql<number>`count(*)`.as("total"),
      })
      .from(posts)
      .where(and(inArray(posts.in_reply_to_id, part), isNull(posts.deleted_at)))
      .groupBy(posts.in_reply_to_id);
    add(unionAll([favouriteCounts, announceCounts, replyCounts]), (rows) => {
      for (const row of rows as Array<{
        kind: string;
        postId: string | null;
        total: number;
      }>) {
        if (row.postId == null) continue;
        if (row.kind === "favourites") {
          out.engagement.favourites.set(row.postId, row.total);
        } else if (row.kind === "announces") {
          out.engagement.announces.set(row.postId, row.total);
        } else if (row.kind === "replies") {
          out.engagement.replies.set(row.postId, row.total);
        }
      }
    });
  }

  // Viewer flags likewise go through one UNION ALL query per chunk.
  for (const part of chunk(postIds)) {
    const stateQueries: unknown[] = [];
    if (input.viewerActorId != null) {
      stateQueries.push(
        client
          .select({
            kind: sql<string>`'favourited'`.as("kind"),
            postId: sql<string>`${favourites.post_id}`.as("postId"),
          })
          .from(favourites)
          .where(
            and(
              eq(favourites.actor_id, input.viewerActorId),
              inArray(favourites.post_id, part),
            ),
          ),
        client
          .select({
            kind: sql<string>`'reblogged'`.as("kind"),
            postId: sql<string>`${announces.post_id}`.as("postId"),
          })
          .from(announces)
          .where(
            and(
              eq(announces.actor_id, input.viewerActorId),
              inArray(announces.post_id, part),
            ),
          ),
      );
    }
    if (input.viewerUserId != null) {
      stateQueries.push(
        client
          .select({
            kind: sql<string>`'bookmarked'`.as("kind"),
            postId: sql<string>`${bookmarks.post_id}`.as("postId"),
          })
          .from(bookmarks)
          .where(
            and(
              eq(bookmarks.user_id, input.viewerUserId),
              inArray(bookmarks.post_id, part),
            ),
          ),
      );
    }
    if (stateQueries.length > 0) {
      add(unionAll(stateQueries), (rows) => {
        for (const row of rows as Array<{ kind: string; postId: string }>) {
          if (row.kind === "favourited") {
            out.viewerState.favourited.add(row.postId);
          } else if (row.kind === "reblogged") {
            out.viewerState.reblogged.add(row.postId);
          } else if (row.kind === "bookmarked") {
            out.viewerState.bookmarked.add(row.postId);
          }
        }
      });
    }
  }

  addPostChunks(
    (part) => selectPostTags(client, part),
    (rows) => {
      for (const [postId, tags] of groupPostTags(rows as PostTagRow[])) {
        out.tags.set(postId, tags);
      }
    },
  );

  addPostChunks(
    (part) => selectReactions(client, part),
    (rows) => {
      for (const [postId, summary] of summarizeReactionRows(
        rows as ReactionRow[],
        input.viewerActorId,
      )) {
        out.reactions.set(postId, summary);
      }
    },
  );

  addPostChunks(
    (part) => selectPostFiles(client, part),
    (rows) => {
      for (const [postId, files] of groupPostFiles(rows as PostFileRow[])) {
        out.files.set(postId, files);
      }
    },
  );

  const results = (await batch(
    db,
    statements as unknown as Parameters<typeof batch>[1],
  )) as readonly unknown[][];
  for (let index = 0; index < results.length; index++) {
    apply[index]?.(results[index] ?? []);
  }
  return out;
}
