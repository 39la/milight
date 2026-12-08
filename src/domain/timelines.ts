import { batchRows, orm } from "../db/client.ts";
import { listFollowingActors } from "../db/tables/follows.ts";
import {
  listHomePostsQueries,
  listPublicPostsQuery,
  type PostPageOptions,
  type PostRecord,
} from "../db/tables/posts.ts";
import {
  listAnnouncesByActorsQueries,
  listPublicAnnouncesQuery,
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

function mergePosts(chunks: PostRecord[][], limit: number): PostRecord[] {
  const byId = new Map(chunks.flat().map((post) => [post.id, post]));
  return [...byId.values()]
    .sort((a, b) => b.id.localeCompare(a.id))
    .slice(0, limit);
}

function mergeAnnounces(
  chunks: AnnounceWithPost[][],
  limit: number,
): AnnounceWithPost[] {
  const byId = new Map(
    chunks.flat().map((announce) => [announce.id, announce]),
  );
  return [...byId.values()]
    .sort((a, b) => b.id.localeCompare(a.id))
    .slice(0, limit);
}

/** Home notes plus boosts by the viewer and the accounts they follow. */
export async function loadHomeTimeline(
  db: D1Database,
  actorId: string,
  options: PostPageOptions,
): Promise<TimelinePage> {
  const following = await listFollowingActors(db, actorId);
  const client = orm(db);
  const postQueries = listHomePostsQueries(client, actorId, following, options);
  const announceQueries = listAnnouncesByActorsQueries(
    client,
    [actorId, ...following],
    options,
  );
  const rows = await batchRows<PostRecord | AnnounceWithPost>(db, [
    ...postQueries,
    ...announceQueries,
  ]);
  return {
    posts: mergePosts(
      rows.slice(0, postQueries.length) as PostRecord[][],
      options.limit,
    ),
    announces: mergeAnnounces(
      rows.slice(postQueries.length) as AnnounceWithPost[][],
      options.limit,
    ),
  };
}

/** Local public notes merged with the viewer's home timeline, newest first. */
export async function loadHybridTimeline(
  db: D1Database,
  actorId: string,
  options: PostPageOptions,
): Promise<TimelinePage> {
  const following = await listFollowingActors(db, actorId);
  const client = orm(db);
  const localPostsQuery = listPublicPostsQuery(client, {
    ...options,
    localOnly: true,
  });
  const homePostQueries = listHomePostsQueries(
    client,
    actorId,
    following,
    options,
  );
  const localAnnouncesQuery = listPublicAnnouncesQuery(client, {
    ...options,
    localOnly: true,
  });
  const homeAnnounceQueries = listAnnouncesByActorsQueries(
    client,
    [actorId, ...following],
    options,
  );

  const rows = await batchRows<PostRecord | AnnounceWithPost>(db, [
    localPostsQuery,
    ...homePostQueries,
    localAnnouncesQuery,
    ...homeAnnounceQueries,
  ]);
  const postCount = 1 + homePostQueries.length;
  const localPosts = rows[0] as PostRecord[];
  const homePosts = rows.slice(1, postCount) as PostRecord[][];
  const localAnnounces = rows[postCount] as AnnounceWithPost[];
  const homeAnnounces = rows.slice(postCount + 1) as AnnounceWithPost[][];

  const postsById = new Map(localPosts.map((post) => [post.id, post]));
  for (const post of mergePosts(homePosts, options.limit)) {
    postsById.set(post.id, post);
  }
  const announcesById = new Map(
    localAnnounces.map((announce) => [announce.id, announce]),
  );
  for (const announce of mergeAnnounces(homeAnnounces, options.limit)) {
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
