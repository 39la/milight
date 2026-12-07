import { listFollowingActors } from "../db/follows.ts";
import {
  listHomePosts,
  listPublicPosts,
  type PostPageOptions,
  type PostRecord,
} from "../db/posts.ts";

/**
 * Timelines that need more than one query. Single-source timelines stay in the
 * route (they are one `db/` call).
 */

// TODO: renotes (announces) are not merged into these timelines yet.
export async function loadHomeTimeline(
  db: D1Database,
  actorId: string,
  options: PostPageOptions,
): Promise<PostRecord[]> {
  const following = await listFollowingActors(db, actorId);
  return await listHomePosts(db, actorId, following, options);
}

/** Local public notes merged with the viewer's home timeline, newest first. */
export async function loadHybridTimeline(
  db: D1Database,
  actorId: string,
  options: PostPageOptions,
): Promise<PostRecord[]> {
  const following = await listFollowingActors(db, actorId);
  const [local, home] = await Promise.all([
    listPublicPosts(db, { ...options, localOnly: true }),
    listHomePosts(db, actorId, following, options),
  ]);
  const byId = new Map(local.map((post) => [post.id, post]));
  for (const post of home) byId.set(post.id, post);
  return [...byId.values()]
    .sort((a, b) => (a.id < b.id ? 1 : -1))
    .slice(0, options.limit);
}
