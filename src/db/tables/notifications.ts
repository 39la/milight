import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  notInArray,
} from "drizzle-orm";

import { orm } from "../client.ts";
import { notifications } from "../schema.ts";

export type NotificationRecord = typeof notifications.$inferSelect;
export type NotificationType =
  | "follow"
  | "favourite"
  | "reblog"
  | "mention"
  | "reply"
  | "quote"
  | "reaction"
  | "receiveFollowRequest"
  | "followRequestAccepted";

export interface NewNotification {
  id: string;
  userId: string;
  actorId: string;
  type: NotificationType;
  postId: string | null;
  reaction?: string | null;
  createdAt: string;
}

export async function insertNotifications(
  db: D1Database,
  inputs: NewNotification[],
): Promise<NotificationRecord[]> {
  if (inputs.length === 0) return [];
  const rows: NotificationRecord[] = inputs.map((input) => ({
    id: input.id,
    user_id: input.userId,
    actor_id: input.actorId,
    type: input.type,
    post_id: input.postId,
    reaction: input.reaction ?? null,
    read_at: null,
    created_at: input.createdAt,
  }));
  await orm(db).insert(notifications).values(rows);
  return rows;
}

export async function insertNotification(
  db: D1Database,
  input: NewNotification,
): Promise<NotificationRecord> {
  const [row] = await insertNotifications(db, [input]);
  if (row == null) throw new Error("failed to insert notification");
  return row;
}

export interface NotificationListOptions {
  limit: number;
  maxId?: string;
  sinceId?: string;
  types?: NotificationType[];
  excludeTypes?: NotificationType[];
  sinceDate?: string;
  untilDate?: string;
}

function notificationListQuery(
  client: ReturnType<typeof orm>,
  userId: string,
  options: NotificationListOptions,
) {
  return client
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.user_id, userId),
        ...(options.maxId == null ? [] : [lt(notifications.id, options.maxId)]),
        ...(options.sinceId == null
          ? []
          : [gt(notifications.id, options.sinceId)]),
        ...(options.sinceDate == null
          ? []
          : [gt(notifications.created_at, options.sinceDate)]),
        ...(options.untilDate == null
          ? []
          : [lt(notifications.created_at, options.untilDate)]),
        ...(options.types == null || options.types.length === 0
          ? []
          : [inArray(notifications.type, options.types)]),
        ...(options.excludeTypes == null || options.excludeTypes.length === 0
          ? []
          : [notInArray(notifications.type, options.excludeTypes)]),
      ),
    )
    .orderBy(desc(notifications.id))
    .limit(options.limit);
}

export async function listNotifications(
  db: D1Database,
  userId: string,
  options: NotificationListOptions,
): Promise<NotificationRecord[]> {
  return await notificationListQuery(orm(db), userId, options);
}

/**
 * Lists notifications and marks the user's unread notifications as read in
 * one D1 batch. The select runs before the update in the same transaction, so
 * the returned rows still carry their pre-read timestamps.
 */
export async function listNotificationsAndMarkRead(
  db: D1Database,
  userId: string,
  options: NotificationListOptions,
  now: string,
): Promise<NotificationRecord[]> {
  const client = orm(db);
  const [rows] = await client.batch([
    notificationListQuery(client, userId, options),
    client
      .update(notifications)
      .set({ read_at: now })
      .where(
        and(eq(notifications.user_id, userId), isNull(notifications.read_at)),
      ),
  ]);
  return rows as NotificationRecord[];
}

/**
 * Drops notifications that point at a note. Mirrors the `post_id` FK cascade
 * Misskey gets from hard-deleting notes; milight soft-deletes, so the rows
 * must be removed explicitly.
 */
export async function deleteNotificationsByPostId(
  db: D1Database,
  postId: string,
): Promise<void> {
  await orm(db).delete(notifications).where(eq(notifications.post_id, postId));
}

export async function countUnreadNotifications(
  db: D1Database,
  userId: string,
  options: { excludeTypes?: readonly NotificationType[] } = {},
): Promise<number> {
  const row = await orm(db)
    .select({ total: count() })
    .from(notifications)
    .where(
      and(
        eq(notifications.user_id, userId),
        isNull(notifications.read_at),
        ...(options.excludeTypes == null || options.excludeTypes.length === 0
          ? []
          : [notInArray(notifications.type, [...options.excludeTypes])]),
      ),
    )
    .get();
  return row?.total ?? 0;
}

export async function clearNotifications(
  db: D1Database,
  userId: string,
): Promise<void> {
  await orm(db).delete(notifications).where(eq(notifications.user_id, userId));
}

export async function dismissNotification(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(notifications)
    .where(and(eq(notifications.user_id, userId), eq(notifications.id, id)))
    .returning({ id: notifications.id });
  return deleted.length > 0;
}

/** Notifications for a local user's post go to that post's author. */
export async function insertNotificationForPostAuthor(
  db: D1Database,
  input: {
    id: string;
    authorUserId: string;
    actorId: string;
    type: NotificationType;
    postId: string;
    createdAt: string;
  },
): Promise<void> {
  await insertNotification(db, {
    id: input.id,
    userId: input.authorUserId,
    actorId: input.actorId,
    type: input.type,
    postId: input.postId,
    createdAt: input.createdAt,
  });
}

export async function markAllNotificationsRead(
  db: D1Database,
  userId: string,
  now: string,
): Promise<void> {
  await orm(db)
    .update(notifications)
    .set({ read_at: now })
    .where(
      and(eq(notifications.user_id, userId), isNull(notifications.read_at)),
    );
}

export async function markNotificationRead(
  db: D1Database,
  userId: string,
  id: string,
  now: string,
): Promise<boolean> {
  const updated = await orm(db)
    .update(notifications)
    .set({ read_at: now })
    .where(and(eq(notifications.user_id, userId), eq(notifications.id, id)))
    .returning({ id: notifications.id });
  return updated.length > 0;
}
