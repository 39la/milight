import { and, asc, count, eq, inArray } from "drizzle-orm";

import { orm } from "./client.ts";
import type { NewActorKey } from "./keys.ts";
import { actor_keys, users, type ProfileField } from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

export type UserRecord = typeof users.$inferSelect;

export interface NewUser {
  id: string;
  username: string;
  display_name: string;
  bio: string;
  created_at: string;
  updated_at: string;
}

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
  return await orm(db).select().from(users).where(inArray(users.id, ids));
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

export async function insertUserWithKeys(
  db: D1Database,
  user: NewUser,
  keys: NewActorKey[],
): Promise<UserRecord> {
  const client = orm(db);
  const statements = [
    client.insert(users).values(parseRow(insertSchemas.user, user)).returning(),
    ...keys.map((key) =>
      client.insert(actor_keys).values(
        parseRow(insertSchemas.actorKey, {
          user_id: user.id,
          key_type: key.key_type,
          public_jwk: key.public_jwk,
          private_jwk: key.private_jwk,
          created_at: key.created_at,
        }),
      ),
    ),
  ];
  const results = (await client.batch(
    statements as [
      (typeof statements)[number],
      ...(typeof statements)[number][],
    ],
  )) as [UserRecord[], ...unknown[]];
  const inserted = results[0][0];
  if (inserted == null) throw new Error("failed to insert the user");
  return inserted;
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
  now: string;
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
  await orm(db).update(users).set(set).where(eq(users.id, id));
  return await findUserById(db, id);
}
