import {
  findFollowBetween,
  listAcceptedFolloweeIds,
} from "../db/tables/follows.ts";
import { findLivePost, type PostRecord } from "../db/tables/posts.ts";

/** Broader audiences have larger ranks (public 3 … direct 0). */
export function visibilityRank(visibility: PostRecord["visibility"]): number {
  switch (visibility) {
    case "public":
      return 3;
    case "unlisted":
      return 2;
    case "followers":
      return 1;
    case "direct":
      return 0;
    default:
      return 0;
  }
}

/**
 * Whether an Announce of this post may be broadcast to the announcer's
 * followers. Direct posts are never announceable. Followers-only posts may
 * only be announced by their author; boosting somebody else's followers-only
 * post must not redistribute it to a wider audience.
 */
export function canAnnounceToFollowers(
  post: PostRecord,
  announcerActorId: string,
): boolean {
  if (post.deleted_at != null) return false;
  if (post.visibility === "public" || post.visibility === "unlisted") {
    return true;
  }
  return post.visibility === "followers" && post.actor_id === announcerActorId;
}

/**
 * Audience check shared by both facades.
 *
 * - `public` / `unlisted` (`home` in Misskey): anyone
 * - `followers`: the author or an accepted follower of the author
 * - `direct` / `specified`: the author and the actors in `visible_actor_ids`
 */
export async function canViewPost(
  db: D1Database,
  post: PostRecord,
  viewerActorId: string | null,
): Promise<boolean> {
  if (post.deleted_at != null) return false;
  if (post.visibility === "public" || post.visibility === "unlisted") {
    return true;
  }
  if (viewerActorId == null) return false;
  if (viewerActorId === post.actor_id) return true;
  if (post.visibility === "direct") {
    return post.visible_actor_ids.includes(viewerActorId);
  }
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
  const followerOnlyAuthors =
    viewerActorId == null
      ? []
      : [
          ...new Set(
            posts.flatMap((post) =>
              post.visibility === "followers" && post.actor_id !== viewerActorId
                ? [post.actor_id]
                : [],
            ),
          ),
        ];
  const allowed =
    viewerActorId == null
      ? new Set<string>()
      : await listAcceptedFolloweeIds(db, viewerActorId, followerOnlyAuthors);

  return posts.filter((post) => {
    if (post.deleted_at != null) return false;
    if (post.visibility === "public" || post.visibility === "unlisted") {
      return true;
    }
    if (viewerActorId == null) return false;
    if (viewerActorId === post.actor_id) return true;
    if (post.visibility === "direct") {
      return post.visible_actor_ids.includes(viewerActorId);
    }
    if (post.visibility !== "followers") return false;
    return allowed.has(post.actor_id);
  });
}
