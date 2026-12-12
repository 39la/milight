import { and, desc, eq } from "drizzle-orm";

import { orm } from "../client.ts";
import { idConditions, type PageIds } from "../pagination.ts";
import { favourites } from "../schema.ts";

export type FavouriteRecord = typeof favourites.$inferSelect;

export async function addFavourite(
  db: D1Database,
  input: {
    id: string;
    actorId: string;
    postId: string;
    uri: string;
    createdAt: string;
  },
): Promise<boolean> {
  const inserted = await orm(db)
    .insert(favourites)
    .values({
      id: input.id,
      actor_id: input.actorId,
      post_id: input.postId,
      uri: input.uri,
      created_at: input.createdAt,
    })
    .onConflictDoNothing({
      target: [favourites.actor_id, favourites.post_id],
    })
    .returning({ id: favourites.id });
  return inserted.length > 0;
}

export async function removeFavourite(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<FavouriteRecord | null> {
  const removed = await orm(db)
    .delete(favourites)
    .where(
      and(eq(favourites.actor_id, actorId), eq(favourites.post_id, postId)),
    )
    .returning();
  return removed[0] ?? null;
}

export async function findFavourite(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<FavouriteRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(favourites)
      .where(
        and(eq(favourites.actor_id, actorId), eq(favourites.post_id, postId)),
      )
      .get()) ?? null
  );
}

export async function findFavouriteByUri(
  db: D1Database,
  uri: string,
): Promise<FavouriteRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(favourites)
      .where(eq(favourites.uri, uri))
      .get()) ?? null
  );
}

export async function listFavouritePosts(
  db: D1Database,
  actorId: string,
  options: PageIds,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: favourites.post_id })
    .from(favourites)
    .where(
      and(
        eq(favourites.actor_id, actorId),
        ...idConditions(favourites.post_id, options),
      ),
    )
    .orderBy(desc(favourites.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

/** Favourite rows in newest-first order, for `i/favorites`. */
export async function listFavouritesByActor(
  db: D1Database,
  actorId: string,
  options: PageIds,
): Promise<FavouriteRecord[]> {
  return await orm(db)
    .select()
    .from(favourites)
    .where(
      and(
        eq(favourites.actor_id, actorId),
        ...idConditions(favourites.id, options),
      ),
    )
    .orderBy(desc(favourites.id))
    .limit(options.limit);
}
