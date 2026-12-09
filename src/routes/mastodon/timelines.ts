import { Hono } from "hono";

import { presentStatuses } from "../../api/mastodon/present.ts";
import { listFollowingActors } from "../../db/tables/follows.ts";
import { listHomePosts, listPublicPosts } from "../../db/tables/posts.ts";
import { listAnnouncesByActors } from "../../db/tables/announces.ts";
import { findPostsByIds } from "../../db/tables/posts.ts";
import { listPostIdsByTag } from "../../db/tables/tags.ts";
import { ANONYMOUS, loadPostViews } from "../../domain/views.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import {
  pageOptions,
  presentAnnounceEntries,
  requireUser,
  viewerOf,
} from "./shared.ts";

/** `/api/v1/timelines/*`. */
export const timelinesRoutes = new Hono<AppEnv>();

timelinesRoutes.get("/home", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;

  const options = pageOptions(c);
  const following = await listFollowingActors(c.env.DB, auth.actor.id);
  const [posts, announces] = await Promise.all([
    listHomePosts(c.env.DB, auth.actor.id, following, options),
    listAnnouncesByActors(c.env.DB, [auth.actor.id, ...following], options),
  ]);

  const entries = [
    ...posts.map((post) => ({ id: post.id, post })),
    ...announces.map((announce) => ({ id: announce.id, announce })),
  ]
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .slice(0, options.limit);

  const viewer = viewerOf(auth);
  const postsToPresent = entries.flatMap((entry) =>
    "post" in entry ? [entry.post] : [],
  );
  const statuses = presentStatuses(
    await loadPostViews(c.env.DB, postsToPresent, viewer),
    auth.origin,
  );
  const byId = new Map(
    postsToPresent.map((post, index) => [post.id, statuses[index]]),
  );

  // Boosts are presented in one batch. Calling presentAnnounceEntry per boost
  // adds several D1 round trips for every item on the page.
  const announceEntries = entries.flatMap((entry) =>
    "announce" in entry ? [entry.announce] : [],
  );
  const presentedAnnounces = await presentAnnounceEntries(
    c.env.DB,
    auth.origin,
    announceEntries,
    viewer,
  );
  const announceById = new Map(
    presentedAnnounces.map((status) => [String(status.id), status]),
  );

  return c.json(
    entries.flatMap((entry) => {
      if ("post" in entry) {
        const status = byId.get(entry.post.id);
        return status == null ? [] : [status];
      }
      const status = announceById.get(entry.announce.id);
      return status == null ? [] : [status];
    }),
  );
});

timelinesRoutes.get("/public", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const localOnly = c.req.query("local") === "true";
  const posts = await listPublicPosts(c.env.DB, {
    ...pageOptions(c),
    localOnly,
  });
  return c.json(
    presentStatuses(await loadPostViews(c.env.DB, posts, ANONYMOUS), origin),
  );
});

timelinesRoutes.get("/tag/:tag", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const ids = await listPostIdsByTag(
    c.env.DB,
    (c.req.param("tag") ?? "").toLowerCase(),
    pageOptions(c),
  );
  const byId = new Map((await findPostsByIds(c.env.DB, ids)).entries());
  const posts = ids.flatMap((id) => {
    const post = byId.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  return c.json(
    presentStatuses(await loadPostViews(c.env.DB, posts, ANONYMOUS), origin),
  );
});
