import { and, count, eq, inArray, isNull } from "drizzle-orm";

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

  addPostChunks(
    (part) =>
      client
        .select({ postId: favourites.post_id, total: count() })
        .from(favourites)
        .where(inArray(favourites.post_id, part))
        .groupBy(favourites.post_id),
    (rows) => {
      for (const row of rows as Array<{ postId: string; total: number }>) {
        out.engagement.favourites.set(row.postId, row.total);
      }
    },
  );
  addPostChunks(
    (part) =>
      client
        .select({ postId: announces.post_id, total: count() })
        .from(announces)
        .where(inArray(announces.post_id, part))
        .groupBy(announces.post_id),
    (rows) => {
      for (const row of rows as Array<{ postId: string; total: number }>) {
        out.engagement.announces.set(row.postId, row.total);
      }
    },
  );
  addPostChunks(
    (part) =>
      client
        .select({ parentId: posts.in_reply_to_id, total: count() })
        .from(posts)
        .where(
          and(inArray(posts.in_reply_to_id, part), isNull(posts.deleted_at)),
        )
        .groupBy(posts.in_reply_to_id),
    (rows) => {
      for (const row of rows as Array<{
        parentId: string | null;
        total: number;
      }>) {
        if (row.parentId != null) {
          out.engagement.replies.set(row.parentId, row.total);
        }
      }
    },
  );

  if (input.viewerActorId != null) {
    addPostChunks(
      (part) =>
        client
          .select({ postId: favourites.post_id })
          .from(favourites)
          .where(
            and(
              eq(favourites.actor_id, input.viewerActorId!),
              inArray(favourites.post_id, part),
            ),
          ),
      (rows) => {
        for (const row of rows as Array<{ postId: string }>) {
          out.viewerState.favourited.add(row.postId);
        }
      },
    );
    addPostChunks(
      (part) =>
        client
          .select({ postId: announces.post_id })
          .from(announces)
          .where(
            and(
              eq(announces.actor_id, input.viewerActorId!),
              inArray(announces.post_id, part),
            ),
          ),
      (rows) => {
        for (const row of rows as Array<{ postId: string }>) {
          out.viewerState.reblogged.add(row.postId);
        }
      },
    );
  }
  if (input.viewerUserId != null) {
    addPostChunks(
      (part) =>
        client
          .select({ postId: bookmarks.post_id })
          .from(bookmarks)
          .where(
            and(
              eq(bookmarks.user_id, input.viewerUserId!),
              inArray(bookmarks.post_id, part),
            ),
          ),
      (rows) => {
        for (const row of rows as Array<{ postId: string }>) {
          out.viewerState.bookmarked.add(row.postId);
        }
      },
    );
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
