import { and, desc, eq, gt, inArray, isNull, lt } from "drizzle-orm";

import { batchRows, chunk, orm, type Database, type Query } from "../client.ts";
import { idConditions, type PageIds } from "../pagination.ts";
import { actors, announces, posts } from "../schema.ts";

export type AnnounceRecord = typeof announces.$inferSelect;

export async function addAnnounce(
  db: D1Database,
  input: {
    id: string;
    actorId: string;
    postId: string;
    uri: string;
    createdAt: string;
  },
): Promise<AnnounceRecord | null> {
  const [inserted] = await orm(db)
    .insert(announces)
    .values({
      id: input.id,
      actor_id: input.actorId,
      post_id: input.postId,
      uri: input.uri,
      created_at: input.createdAt,
    })
    .onConflictDoNothing({
      target: [announces.actor_id, announces.post_id],
    })
    .returning();
  return inserted ?? null;
}

export async function removeAnnounce(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<AnnounceRecord | null> {
  const removed = await orm(db)
    .delete(announces)
    .where(and(eq(announces.actor_id, actorId), eq(announces.post_id, postId)))
    .returning();
  return removed[0] ?? null;
}

export async function findAnnounce(
  db: D1Database,
  actorId: string,
  postId: string,
): Promise<AnnounceRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(announces)
      .where(
        and(eq(announces.actor_id, actorId), eq(announces.post_id, postId)),
      )
      .get()) ?? null
  );
}

export interface AnnounceWithPost {
  id: string;
  actor_id: string;
  post_id: string;
  uri: string;
  created_at: string;
}

/** Boosts by a set of actors, newest first, for the home timeline merge. */
export function listAnnouncesByActorsQueries(
  client: Database,
  actorIds: string[],
  options: PageIds,
): Query[] {
  if (actorIds.length === 0) return [];
  return chunk(actorIds).map((part) =>
    client
      .select({
        id: announces.id,
        actor_id: announces.actor_id,
        post_id: announces.post_id,
        uri: announces.uri,
        created_at: announces.created_at,
      })
      .from(announces)
      .where(
        and(
          inArray(announces.actor_id, part),
          ...(options.maxId == null ? [] : [lt(announces.id, options.maxId)]),
          ...(options.sinceId == null
            ? []
            : [gt(announces.id, options.sinceId)]),
        ),
      )
      .orderBy(desc(announces.id))
      .limit(options.limit),
  );
}

export async function listAnnouncesByActors(
  db: D1Database,
  actorIds: string[],
  options: PageIds,
): Promise<AnnounceWithPost[]> {
  const rows = await batchRows<AnnounceWithPost>(
    db,
    listAnnouncesByActorsQueries(orm(db), actorIds, options),
  );
  return rows
    .flat()
    .sort((a, b) => b.id.localeCompare(a.id))
    .slice(0, options.limit);
}

/** Public boosts for local/global timelines. Targets must be public. */
export function listPublicAnnouncesQuery(
  client: Database,
  options: PageIds & { localOnly?: boolean },
) {
  return client
    .select({
      id: announces.id,
      actor_id: announces.actor_id,
      post_id: announces.post_id,
      uri: announces.uri,
      created_at: announces.created_at,
    })
    .from(announces)
    .innerJoin(actors, eq(actors.id, announces.actor_id))
    .innerJoin(posts, eq(posts.id, announces.post_id))
    .where(
      and(
        isNull(posts.deleted_at),
        eq(posts.visibility, "public"),
        ...(options.localOnly ? [isNull(actors.domain)] : []),
        ...idConditions(announces.id, options),
      ),
    )
    .orderBy(desc(announces.id))
    .limit(options.limit);
}

export async function listPublicAnnounces(
  db: D1Database,
  options: PageIds & { localOnly?: boolean },
): Promise<AnnounceWithPost[]> {
  return await listPublicAnnouncesQuery(orm(db), options);
}

/** Notes an actor boosted, newest first, as original post ids. */
export async function listAnnouncedPostIds(
  db: D1Database,
  actorId: string,
  options: PageIds,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ postId: announces.post_id })
    .from(announces)
    .where(
      and(
        eq(announces.actor_id, actorId),
        ...(options.maxId == null
          ? []
          : [lt(announces.post_id, options.maxId)]),
        ...(options.sinceId == null
          ? []
          : [gt(announces.post_id, options.sinceId)]),
      ),
    )
    .orderBy(desc(announces.post_id))
    .limit(options.limit);
  return rows.map((row) => row.postId);
}

export async function listAnnouncesByPost(
  db: D1Database,
  postId: string,
  limit: number,
): Promise<AnnounceRecord[]> {
  return await orm(db)
    .select()
    .from(announces)
    .where(eq(announces.post_id, postId))
    .orderBy(desc(announces.id))
    .limit(limit);
}

export async function findAnnounceByUri(
  db: D1Database,
  uri: string,
): Promise<AnnounceRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(announces)
      .where(eq(announces.uri, uri))
      .get()) ?? null
  );
}

export async function findAnnounceById(
  db: D1Database,
  id: string,
): Promise<AnnounceRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(announces)
      .where(eq(announces.id, id))
      .get()) ?? null
  );
}
