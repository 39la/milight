import { listFollowingActors } from "../db/tables/follows.ts";
import {
  listHomePosts,
  listPublicPosts,
  type PostPageOptions,
  type PostRecord,
} from "../db/tables/posts.ts";
import {
  listAnnouncesByActors,
  listPublicAnnounces,
  type AnnounceWithPost,
} from "../db/tables/announces.ts";

/**
 * Timelines that need more than one query. Single-source timelines stay in the
 * route (they are one `db/` call).
 */

export interface TimelinePage {
  posts: PostRecord[];
  announces: AnnounceWithPost[];
}

/** Home notes plus boosts by the viewer and the accounts they follow. */
export async function loadHomeTimeline(
  db: D1Database,
  actorId: string,
  options: PostPageOptions,
): Promise<TimelinePage> {
  const following = await listFollowingActors(db, actorId);
  const [posts, announces] = await Promise.all([
    listHomePosts(db, actorId, following, options),
    listAnnouncesByActors(db, [actorId, ...following], options),
  ]);
  return { posts, announces };
}

/** Local public notes merged with the viewer's home timeline, newest first. */
export async function loadHybridTimeline(
  db: D1Database,
  actorId: string,
  options: PostPageOptions,
): Promise<TimelinePage> {
  const following = await listFollowingActors(db, actorId);
  const [localPosts, homePosts, localAnnounces, homeAnnounces] =
    await Promise.all([
      listPublicPosts(db, { ...options, localOnly: true }),
      listHomePosts(db, actorId, following, options),
      listPublicAnnounces(db, { ...options, localOnly: true }),
      listAnnouncesByActors(db, [actorId, ...following], options),
    ]);

  const postsById = new Map(localPosts.map((post) => [post.id, post]));
  for (const post of homePosts) postsById.set(post.id, post);
  const announcesById = new Map(
    localAnnounces.map((announce) => [announce.id, announce]),
  );
  for (const announce of homeAnnounces) {
    announcesById.set(announce.id, announce);
  }

  return {
    posts: [...postsById.values()]
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, options.limit),
    announces: [...announcesById.values()]
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, options.limit),
  };
}
