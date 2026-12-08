import { Hono } from "hono";

import { parseMarkers } from "../../api/mastodon/params.ts";
import { presentStatuses } from "../../api/mastodon/present.ts";
import { serializeMarkers } from "../../api/mastodon/serializers.ts";
import { loadPostViews, type ViewerRef } from "../../domain/views.ts";
import { listMarkers, upsertMarker } from "../../db/tables/markers.ts";
import { listBookmarkedPosts } from "../../db/tables/bookmarks.ts";
import { listFavouritePosts } from "../../db/tables/favourites.ts";
import { findPostsByIds } from "../../db/tables/posts.ts";
import { listRelationActorIds } from "../../db/tables/relations.ts";
import { readRequestObject } from "../../lib/http.ts";
import type { AppEnv } from "../../types.ts";
import {
  pageOptions,
  presentAccounts,
  requireUser,
  viewerOf,
} from "./shared.ts";

/**
 * Root-mounted `/api/v1` endpoints: favourites, bookmarks, blocks, mutes,
 * markers, and the small defaults clients fetch on boot.
 */
export const collectionRoutes = new Hono<AppEnv>();

async function presentPostsByIds(
  db: D1Database,
  origin: string,
  ids: string[],
  viewer: ViewerRef,
) {
  const byId = await findPostsByIds(db, ids);
  const ordered = ids.flatMap((id) => {
    const post = byId.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  return presentStatuses(await loadPostViews(db, ordered, viewer), origin);
}

collectionRoutes.get("/favourites", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const ids = await listFavouritePosts(c.env.DB, auth.actor.id, pageOptions(c));
  return c.json(
    await presentPostsByIds(c.env.DB, auth.origin, ids, viewerOf(auth)),
  );
});

collectionRoutes.get("/bookmarks", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const ids = await listBookmarkedPosts(c.env.DB, auth.user.id, pageOptions(c));
  return c.json(
    await presentPostsByIds(c.env.DB, auth.origin, ids, viewerOf(auth)),
  );
});

collectionRoutes.get("/blocks", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const ids = await listRelationActorIds(
    c.env.DB,
    "block",
    auth.user.id,
    pageOptions(c).limit,
  );
  return c.json(await presentAccounts(c.env.DB, auth.origin, ids));
});

collectionRoutes.get("/mutes", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const ids = await listRelationActorIds(
    c.env.DB,
    "mute",
    auth.user.id,
    pageOptions(c).limit,
  );
  return c.json(await presentAccounts(c.env.DB, auth.origin, ids));
});

collectionRoutes.get("/markers", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const timelines =
    c.req.queries("timeline[]") ?? c.req.queries("timeline") ?? [];
  const rows = await listMarkers(c.env.DB, auth.user.id, timelines);
  return c.json(serializeMarkers(rows));
});

collectionRoutes.post("/markers", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const values = await readRequestObject(c);
  const entries = parseMarkers(values);
  const now = new Date().toISOString();
  for (const entry of entries) {
    await upsertMarker(c.env.DB, {
      userId: auth.user.id,
      timeline: entry.timeline,
      lastReadId: entry.lastReadId,
      updatedAt: now,
    });
  }
  const rows = await listMarkers(
    c.env.DB,
    auth.user.id,
    entries.map((entry) => entry.timeline),
  );
  return c.json(serializeMarkers(rows));
});
