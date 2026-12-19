import { and, desc, eq, gt, inArray, isNotNull, lt } from "drizzle-orm";

import { batchRows, chunk, orm } from "../client.ts";
import { actors, follows } from "../schema.ts";

export type FollowRecord = typeof follows.$inferSelect;

export type NewFollow = typeof follows.$inferInsert;

export async function findFollowByUri(
  db: D1Database,
  uri: string,
): Promise<FollowRecord | null> {
  return (
    (await orm(db).select().from(follows).where(eq(follows.uri, uri)).get()) ??
    null
  );
}

export async function upsertFollow(
  db: D1Database,
  follow: NewFollow,
): Promise<void> {
  await orm(db)
    .insert(follows)
    .values(follow)
    .onConflictDoUpdate({
      target: [follows.follower_id, follows.followee_id],
      set: {
        state: follow.state,
        uri: follow.uri,
        accepted_at: follow.accepted_at,
      },
    });
}

export interface FollowListOptions {
  limit: number;
  maxId?: string;
  sinceId?: string;
  /** Only follows whose notification setting is enabled. */
  notification?: boolean;
}

export async function listFollowerFollows(
  db: D1Database,
  followeeId: string,
  options: FollowListOptions,
): Promise<FollowRecord[]> {
  return await orm(db)
    .select()
    .from(follows)
    .where(
      and(
        eq(follows.followee_id, followeeId),
        eq(follows.state, "accepted"),
        ...(options.maxId == null ? [] : [lt(follows.id, options.maxId)]),
        ...(options.sinceId == null ? [] : [gt(follows.id, options.sinceId)]),
      ),
    )
    .orderBy(desc(follows.id))
    .limit(options.limit);
}

export async function listFollowingFollows(
  db: D1Database,
  followerId: string,
  options: FollowListOptions,
): Promise<FollowRecord[]> {
  return await orm(db)
    .select()
    .from(follows)
    .where(
      and(
        eq(follows.follower_id, followerId),
        eq(follows.state, "accepted"),
        ...(options.notification ? [isNotNull(follows.notify)] : []),
        ...(options.maxId == null ? [] : [lt(follows.id, options.maxId)]),
        ...(options.sinceId == null ? [] : [gt(follows.id, options.sinceId)]),
      ),
    )
    .orderBy(desc(follows.id))
    .limit(options.limit);
}

export async function updateFollowNotification(
  db: D1Database,
  followerId: string,
  followeeId: string,
  notify: string | null,
): Promise<boolean> {
  const updated = await orm(db)
    .update(follows)
    .set({ notify })
    .where(
      and(
        eq(follows.follower_id, followerId),
        eq(follows.followee_id, followeeId),
      ),
    )
    .returning({ id: follows.id });
  return updated.length > 0;
}

export async function deleteFollowByUri(
  db: D1Database,
  uri: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(follows)
    .where(eq(follows.uri, uri))
    .returning({ id: follows.id });
  return deleted.length > 0;
}

export async function acceptFollowByUri(
  db: D1Database,
  uri: string,
  acceptedAt: string,
): Promise<boolean> {
  const updated = await orm(db)
    .update(follows)
    .set({ state: "accepted", accepted_at: acceptedAt })
    .where(and(eq(follows.uri, uri), eq(follows.state, "pending")))
    .returning({ id: follows.id });
  return updated.length > 0;
}

/** Accepts a pending follow while reconciling the Follow URI the peer saw. */
export async function acceptPendingFollow(
  db: D1Database,
  followId: string,
  uri: string,
  acceptedAt: string,
): Promise<boolean> {
  const updated = await orm(db)
    .update(follows)
    .set({ state: "accepted", uri, accepted_at: acceptedAt })
    .where(and(eq(follows.id, followId), eq(follows.state, "pending")))
    .returning({ id: follows.id });
  return updated.length > 0;
}

export async function deleteFollowBetween(
  db: D1Database,
  followerId: string,
  followeeId: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(follows)
    .where(
      and(
        eq(follows.follower_id, followerId),
        eq(follows.followee_id, followeeId),
      ),
    )
    .returning({ id: follows.id });
  return deleted.length > 0;
}

export async function listFollowerUris(
  db: D1Database,
  followeeId: string,
  limit = 100,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ uri: actors.uri })
    .from(follows)
    .innerJoin(actors, eq(actors.id, follows.follower_id))
    .where(
      and(
        eq(follows.followee_id, followeeId),
        eq(follows.state, "accepted"),
        isNotNull(actors.uri),
      ),
    )
    .orderBy(desc(follows.created_at))
    .limit(limit);
  return rows.flatMap((row) => (row.uri == null ? [] : [row.uri]));
}

/**
 * Whether the account has at least one accepted remote follower.
 *
 * Local followers do not need ActivityPub delivery, so outbound paths use
 * this instead of a generic follower count to avoid building Fedify for a
 * fully local renote/post.
 */
export async function hasRemoteFollowers(
  db: D1Database,
  followeeId: string,
): Promise<boolean> {
  const row = await orm(db)
    .select({ id: follows.id })
    .from(follows)
    .innerJoin(actors, eq(actors.id, follows.follower_id))
    .where(
      and(
        eq(follows.followee_id, followeeId),
        eq(follows.state, "accepted"),
        isNotNull(actors.domain),
      ),
    )
    .limit(1)
    .get();
  return row != null;
}

/**
 * Followers with the inbox information Fedify needs to deliver an activity.
 *
 * A bare URI is enough for the followers collection document, but
 * `sendActivity(..., "followers", ...)` resolves delivery targets from this
 * dispatcher too; omitting the inbox makes Fedify skip every recipient.
 */
export interface FollowerRecipient {
  uri: string;
  inboxUrl: string | null;
  sharedInboxUrl: string | null;
}

export interface FollowPageOptions {
  limit?: number;
  /** ULID of the last item from the previous page. */
  cursor?: string | null;
}

export interface FollowerRecipientPage {
  items: FollowerRecipient[];
  nextCursor: string | null;
}

export async function listFollowerRecipients(
  db: D1Database,
  followeeId: string,
  options: FollowPageOptions = {},
): Promise<FollowerRecipientPage> {
  const limit = options.limit ?? 50;
  const rows = await orm(db)
    .select({
      id: follows.id,
      uri: actors.uri,
      inboxUrl: actors.inbox_url,
      sharedInboxUrl: actors.shared_inbox_url,
    })
    .from(follows)
    .innerJoin(actors, eq(actors.id, follows.follower_id))
    .where(
      and(
        eq(follows.followee_id, followeeId),
        eq(follows.state, "accepted"),
        isNotNull(actors.uri),
        ...(options.cursor == null ? [] : [lt(follows.id, options.cursor)]),
      ),
    )
    .orderBy(desc(follows.id))
    .limit(limit);

  const items = rows.flatMap((row) =>
    row.uri == null
      ? []
      : [
          {
            uri: row.uri,
            inboxUrl: row.inboxUrl,
            sharedInboxUrl: row.sharedInboxUrl,
          },
        ],
  );
  return {
    items,
    nextCursor: rows.length === limit ? (rows.at(-1)?.id ?? null) : null,
  };
}

export interface FollowingPage {
  items: string[];
  nextCursor: string | null;
}

export async function listFollowingUris(
  db: D1Database,
  followerId: string,
  options: FollowPageOptions = {},
): Promise<FollowingPage> {
  const limit = options.limit ?? 50;
  const rows = await orm(db)
    .select({ id: follows.id, uri: actors.uri })
    .from(follows)
    .innerJoin(actors, eq(actors.id, follows.followee_id))
    .where(
      and(
        eq(follows.follower_id, followerId),
        eq(follows.state, "accepted"),
        isNotNull(actors.uri),
        ...(options.cursor == null ? [] : [lt(follows.id, options.cursor)]),
      ),
    )
    .orderBy(desc(follows.id))
    .limit(limit);

  return {
    items: rows.flatMap((row) => (row.uri == null ? [] : [row.uri])),
    nextCursor: rows.length === limit ? (rows.at(-1)?.id ?? null) : null,
  };
}

export async function findFollowBetween(
  db: D1Database,
  followerId: string,
  followeeId: string,
): Promise<FollowRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(follows)
      .where(
        and(
          eq(follows.follower_id, followerId),
          eq(follows.followee_id, followeeId),
        ),
      )
      .get()) ?? null
  );
}

export async function listFollowingActors(
  db: D1Database,
  followerId: string,
  limit = 500,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ actorId: follows.followee_id })
    .from(follows)
    .where(
      and(eq(follows.follower_id, followerId), eq(follows.state, "accepted")),
    )
    .limit(limit);
  return rows.map((row) => row.actorId);
}

export async function listFollowerActors(
  db: D1Database,
  followeeId: string,
  limit = 500,
): Promise<string[]> {
  const rows = await orm(db)
    .select({ actorId: follows.follower_id })
    .from(follows)
    .where(
      and(eq(follows.followee_id, followeeId), eq(follows.state, "accepted")),
    )
    .limit(limit);
  return rows.map((row) => row.actorId);
}

/** Accepted follower actor ids for a followee, as a set for streaming fan-out. */
export async function listFollowBetweenIds(
  db: D1Database,
  followeeId: string,
  limit = 5000,
): Promise<Set<string>> {
  const rows = await orm(db)
    .select({ followerId: follows.follower_id })
    .from(follows)
    .where(
      and(eq(follows.followee_id, followeeId), eq(follows.state, "accepted")),
    )
    .limit(limit);
  return new Set(rows.map((row) => row.followerId));
}

/**
 * Accepted followees among `followeeIds`, for batched audience checks.
 * Avoids one follow lookup per followers-only post.
 */
export async function listAcceptedFolloweeIds(
  db: D1Database,
  followerId: string,
  followeeIds: string[],
): Promise<Set<string>> {
  if (followeeIds.length === 0) return new Set();
  const client = orm(db);
  const rows = await batchRows<{ followeeId: string }>(
    db,
    chunk([...new Set(followeeIds)]).map((part) =>
      client
        .select({ followeeId: follows.followee_id })
        .from(follows)
        .where(
          and(
            eq(follows.follower_id, followerId),
            eq(follows.state, "accepted"),
            inArray(follows.followee_id, part),
          ),
        ),
    ),
  );
  return new Set(rows.flat().map((row) => row.followeeId));
}

export async function acceptFollowBetween(
  db: D1Database,
  followerId: string,
  followeeId: string,
  acceptedAt: string,
): Promise<boolean> {
  const updated = await orm(db)
    .update(follows)
    .set({ state: "accepted", accepted_at: acceptedAt })
    .where(
      and(
        eq(follows.follower_id, followerId),
        eq(follows.followee_id, followeeId),
        eq(follows.state, "pending"),
      ),
    )
    .returning({ id: follows.id });
  return updated.length > 0;
}

export async function rejectFollowBetween(
  db: D1Database,
  followerId: string,
  followeeId: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(follows)
    .where(
      and(
        eq(follows.follower_id, followerId),
        eq(follows.followee_id, followeeId),
        eq(follows.state, "pending"),
      ),
    )
    .returning({ id: follows.id });
  return deleted.length > 0;
}

export async function listPendingFollows(
  db: D1Database,
  followeeId: string,
  options: FollowListOptions,
): Promise<FollowRecord[]> {
  return await orm(db)
    .select()
    .from(follows)
    .where(
      and(
        eq(follows.followee_id, followeeId),
        eq(follows.state, "pending"),
        ...(options.maxId == null ? [] : [lt(follows.id, options.maxId)]),
        ...(options.sinceId == null ? [] : [gt(follows.id, options.sinceId)]),
      ),
    )
    .orderBy(desc(follows.id))
    .limit(options.limit);
}
