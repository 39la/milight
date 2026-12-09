import { and, asc, count, eq, inArray } from "drizzle-orm";

import { batchRows, chunk, orm } from "../client.ts";
import {
  users,
  type NotificationRecieveConfig,
  type ProfileField,
} from "../schema.ts";

export type UserRecord = typeof users.$inferSelect;

export type NewUser = typeof users.$inferInsert;

export async function findUserByUsername(
  db: D1Database,
  username: string,
): Promise<UserRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(users)
      .where(and(eq(users.username, username), eq(users.is_suspended, 0)))
      .get()) ?? null
  );
}

export async function findUserById(
  db: D1Database,
  id: string,
): Promise<UserRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(users)
      .where(and(eq(users.id, id), eq(users.is_suspended, 0)))
      .get()) ?? null
  );
}

export async function findUsersByIds(
  db: D1Database,
  ids: string[],
): Promise<UserRecord[]> {
  if (ids.length === 0) return [];
  const client = orm(db);
  const rows = await batchRows<UserRecord>(
    db,
    chunk(ids).map((part) =>
      client.select().from(users).where(inArray(users.id, part)),
    ),
  );
  return rows.flat();
}

export async function countUsers(db: D1Database): Promise<number> {
  const row = await orm(db).select({ count: count() }).from(users).get();
  return row?.count ?? 0;
}

export async function listUsers(db: D1Database): Promise<UserRecord[]> {
  return await orm(db)
    .select()
    .from(users)
    .where(eq(users.is_suspended, 0))
    .orderBy(asc(users.created_at));
}

export async function findFirstUser(
  db: D1Database,
): Promise<UserRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(users)
      .where(eq(users.is_suspended, 0))
      .orderBy(asc(users.created_at))
      .limit(1)
      .get()) ?? null
  );
}

export interface UserProfileUpdate {
  displayName?: string;
  bio?: string;
  location?: string;
  birthday?: string | null;
  lang?: string | null;
  fields?: ProfileField[];
  isBot?: boolean;
  isCat?: boolean;
  isLocked?: boolean;
  noCrawle?: boolean;
  preventAiLearning?: boolean;
  isExplorable?: boolean;
  hideOnlineStatus?: boolean;
  memo?: string | null;
  followedMessage?: string | null;
  notificationRecieveConfig?: NotificationRecieveConfig;
  avatarFileId?: string | null;
  bannerFileId?: string | null;
  now: string;
}

/** Records one UTC day on which the account logged in. */
export async function recordLoginDay(
  db: D1Database,
  user: UserRecord,
  day: string,
): Promise<number> {
  if (user.logged_in_dates.includes(day)) return user.logged_in_dates.length;
  const dates = [...user.logged_in_dates, day];
  await orm(db)
    .update(users)
    .set({ logged_in_dates: dates })
    .where(eq(users.id, user.id));
  return dates.length;
}

export async function updateUserProfile(
  db: D1Database,
  id: string,
  values: UserProfileUpdate,
): Promise<UserRecord | null> {
  const set: Record<string, unknown> = { updated_at: values.now };
  if (values.displayName != null) set.display_name = values.displayName;
  if (values.bio != null) set.bio = values.bio;
  if (values.location != null) set.location = values.location;
  if (values.birthday !== undefined) set.birthday = values.birthday;
  if (values.lang !== undefined) set.lang = values.lang;
  if (values.fields !== undefined) set.fields = values.fields;
  if (values.isBot !== undefined) set.is_bot = values.isBot ? 1 : 0;
  if (values.isCat !== undefined) set.is_cat = values.isCat ? 1 : 0;
  if (values.isLocked !== undefined) set.is_locked = values.isLocked ? 1 : 0;
  if (values.noCrawle !== undefined) set.no_crawle = values.noCrawle ? 1 : 0;
  if (values.preventAiLearning !== undefined) {
    set.prevent_ai_learning = values.preventAiLearning ? 1 : 0;
  }
  if (values.isExplorable !== undefined) {
    set.is_explorable = values.isExplorable ? 1 : 0;
  }
  if (values.hideOnlineStatus !== undefined) {
    set.hide_online_status = values.hideOnlineStatus ? 1 : 0;
  }
  if (values.memo !== undefined) set.memo = values.memo;
  if (values.followedMessage !== undefined) {
    set.followed_message = values.followedMessage;
  }
  if (values.notificationRecieveConfig !== undefined) {
    set.notification_recieve_config = values.notificationRecieveConfig;
  }
  if (values.avatarFileId !== undefined)
    set.avatar_file_id = values.avatarFileId;
  if (values.bannerFileId !== undefined)
    set.banner_file_id = values.bannerFileId;
  await orm(db).update(users).set(set).where(eq(users.id, id));
  return await findUserById(db, id);
}
