import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";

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
    localOnly?: boolean;
  },
): Promise<AnnounceRecord | null> {
  const [inserted] = await orm(db)
    .insert(announces)
    .values({
      id: input.id,
      actor_id: input.actorId,
      post_id: input.postId,
      uri: input.uri,
      local_only: input.localOnly ? 1 : 0,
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
  local_only: number;
  created_at: string;
}

function announceConditions(options: PageIds) {
  return [
    ...idConditions(announces.id, options),
    ...(options.sinceDate == null
      ? []
      : [gt(announces.created_at, options.sinceDate)]),
    ...(options.untilDate == null
      ? []
      : [lt(announces.created_at, options.untilDate)]),
  ];
}

function announceOrder(options: PageIds) {
  return options.ascending ? asc(announces.id) : desc(announces.id);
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
        local_only: announces.local_only,
        created_at: announces.created_at,
      })
      .from(announces)
      .where(
        and(inArray(announces.actor_id, part), ...announceConditions(options)),
      )
      .orderBy(announceOrder(options))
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
  options: PageIds & { localOnly?: boolean; onlyWithFiles?: boolean },
) {
  return client
    .select({
      id: announces.id,
      actor_id: announces.actor_id,
      post_id: announces.post_id,
      uri: announces.uri,
      local_only: announces.local_only,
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
        ...(options.onlyWithFiles
          ? [
              sql`(exists (select 1 from note_files where note_files.post_id = ${posts.id}) or exists (select 1 from post_attachments where post_attachments.post_id = ${posts.id}))`,
            ]
          : []),
        ...announceConditions(options),
      ),
    )
    .orderBy(announceOrder(options))
    .limit(options.limit);
}

export async function listPublicAnnounces(
  db: D1Database,
  options: PageIds & { localOnly?: boolean; onlyWithFiles?: boolean },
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
  options: PageIds,
): Promise<AnnounceRecord[]> {
  return await orm(db)
    .select()
    .from(announces)
    .where(and(eq(announces.post_id, postId), ...announceConditions(options)))
    .orderBy(announceOrder(options))
    .limit(options.limit);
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
