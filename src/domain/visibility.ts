import { findFollowBetween } from "../db/tables/follows.ts";
import { findLivePost, type PostRecord } from "../db/tables/posts.ts";

/**
 * Audience check shared by both facades.
 *
 * - `public` / `unlisted` (`home` in Misskey): anyone
 * - `followers`: the author or an accepted follower of the author
 * - `direct` / `specified`: the author only (mentions are not modelled yet)
 */
export async function canViewPost(
  db: D1Database,
  post: PostRecord,
  viewerActorId: string | null,
): Promise<boolean> {
  if (post.visibility === "public" || post.visibility === "unlisted") {
    return true;
  }
  if (viewerActorId == null) return false;
  if (viewerActorId === post.actor_id) return true;
  if (post.visibility !== "followers") return false;

  const follow = await findFollowBetween(db, viewerActorId, post.actor_id);
  return follow?.state === "accepted";
}

/** Live post that the viewer may see, or null for either failure. */
export async function findVisiblePost(
  db: D1Database,
  id: string,
  viewerActorId: string | null,
): Promise<PostRecord | null> {
  const post = await findLivePost(db, id);
  if (post == null) return null;
  return (await canViewPost(db, post, viewerActorId)) ? post : null;
}

/** Filters a page of posts down to those the viewer may see. */
export async function filterVisiblePosts(
  db: D1Database,
  posts: PostRecord[],
  viewerActorId: string | null,
): Promise<PostRecord[]> {
  const flags = await Promise.all(
    posts.map((post) => canViewPost(db, post, viewerActorId)),
  );
  return posts.filter((_, index) => flags[index]);
}
