import { and, desc, eq, inArray } from "drizzle-orm";

import { batch, chunk, orm } from "../client.ts";
import { announces, bookmarks, favourites } from "../schema.ts";

/** Counts used by the post view model. */
export interface PostEngagementCounts {
  favourites: Map<string, number>;
  announces: Map<string, number>;
  replies: Map<string, number>;
}

/** Post ids the viewer has favourited, boosted, or bookmarked. */
export async function viewerStateForPosts(
  db: D1Database,
  viewerActorId: string | null,
  viewerUserId: string | null,
  postIds: string[],
): Promise<{
  favourited: Set<string>;
  reblogged: Set<string>;
  bookmarked: Set<string>;
}> {
  const empty = {
    favourited: new Set<string>(),
    reblogged: new Set<string>(),
    bookmarked: new Set<string>(),
  };
  if (postIds.length === 0) return empty;

  const client = orm(db);
  const kinds: Array<"favourited" | "reblogged" | "bookmarked"> = [];
  const statements = [];
  for (const part of chunk(postIds)) {
    if (viewerActorId != null) {
      kinds.push("favourited");
      statements.push(
        client
          .select({ postId: favourites.post_id })
          .from(favourites)
          .where(
            and(
              eq(favourites.actor_id, viewerActorId),
              inArray(favourites.post_id, part),
            ),
          ),
      );
      kinds.push("reblogged");
      statements.push(
        client
          .select({ postId: announces.post_id })
          .from(announces)
          .where(
            and(
              eq(announces.actor_id, viewerActorId),
              inArray(announces.post_id, part),
            ),
          ),
      );
    }
    if (viewerUserId != null) {
      kinds.push("bookmarked");
      statements.push(
        client
          .select({ postId: bookmarks.post_id })
          .from(bookmarks)
          .where(
            and(
              eq(bookmarks.user_id, viewerUserId),
              inArray(bookmarks.post_id, part),
            ),
          ),
      );
    }
  }
  if (statements.length === 0) return empty;

  const results = (await batch(
    db,
    statements as [
      (typeof statements)[number],
      ...(typeof statements)[number][],
    ],
  )) as Array<Array<{ postId: string }>>;
  for (const [index, kind] of kinds.entries()) {
    for (const row of results[index] ?? []) empty[kind].add(row.postId);
  }
  return empty;
}

/** Actor ids that favourited or boosted a post, most recent first. */
export async function listPostActors(
  db: D1Database,
  kind: "favourite" | "announce",
  postId: string,
  limit: number,
): Promise<string[]> {
  const table = kind === "favourite" ? favourites : announces;
  const rows = await orm(db)
    .select({ actorId: table.actor_id })
    .from(table)
    .where(eq(table.post_id, postId))
    .orderBy(desc(table.created_at))
    .limit(limit);
  return rows.map((row) => row.actorId);
}
