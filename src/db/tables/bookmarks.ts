import { and, count, desc, eq } from "drizzle-orm";

import { orm } from "../client.ts";
import { idConditions, type PageIds } from "../pagination.ts";
import { bookmarks } from "../schema.ts";

export async function addBookmark(
  db: D1Database,
  input: { userId: string; postId: string; createdAt: string },
): Promise<boolean> {
  const inserted = await orm(db)
    .insert(bookmarks)
    .values({
      user_id: input.userId,
      post_id: input.postId,
      created_at: input.createdAt,
    })
    .onConflictDoNothing({
      target: [bookmarks.user_id, bookmarks.post_id],
    })
    .returning({ postId: bookmarks.post_id });
  return inserted.length > 0;
}

export async function removeBookmark(
  db: D1Database,
  userId: string,
  postId: string,
): Promise<boolean> {
  const removed = await orm(db)
    .delete(bookmarks)
    .where(and(eq(bookmarks.user_id, userId), eq(bookmarks.post_id, postId)))
    .returning({ postId: bookmarks.post_id });
  return removed.length > 0;
}

export async function listBookmarkedPosts(
  db: D1Database,
  userId: string,
  options: PageIds,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: bookmarks.post_id })
    .from(bookmarks)
    .where(
      and(
        eq(bookmarks.user_id, userId),
        ...idConditions(bookmarks.post_id, options),
      ),
    )
    .orderBy(desc(bookmarks.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

export async function countBookmarks(
  db: D1Database,
  userId: string,
): Promise<number> {
  const row = await orm(db)
    .select({ total: count() })
    .from(bookmarks)
    .where(eq(bookmarks.user_id, userId))
    .get();
  return row?.total ?? 0;
}
