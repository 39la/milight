import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";

import { batchRows, chunk, orm } from "../client.ts";
import { actors, users, type ProfileField } from "../schema.ts";

export type ActorRecord = typeof actors.$inferSelect;

export interface DirectoryOptions {
  origin: "combined" | "local" | "remote";
  hostname?: string | null;
  state: "all" | "alive";
}

/**
 * Actors eligible for the user directory (`users` endpoint). Local accounts
 * must be explorable and not suspended; remote actors are included as-is.
 */
export async function listDirectoryActors(
  db: D1Database,
  options: DirectoryOptions,
): Promise<ActorRecord[]> {
  const conditions = [
    options.origin === "local"
      ? isNull(actors.domain)
      : options.origin === "remote"
        ? isNotNull(actors.domain)
        : undefined,
    options.hostname === undefined
      ? undefined
      : options.hostname === null
        ? isNull(actors.domain)
        : eq(actors.domain, options.hostname.toLowerCase()),
    options.state === "alive"
      ? gt(
          actors.updated_at,
          new Date(Date.now() - 5 * 86_400_000).toISOString(),
        )
      : undefined,
  ].filter((condition) => condition != null);
  const rows = await orm(db)
    .select({ actor: actors })
    .from(actors)
    .leftJoin(users, eq(users.id, actors.user_id))
    .where(
      and(
        ...conditions,
        or(
          isNotNull(actors.domain),
          and(eq(users.is_explorable, 1), eq(users.is_suspended, 0)),
        ),
      ),
    )
    .orderBy(asc(actors.id));
  return rows.map((row) => row.actor);
}

export async function findActorById(
  db: D1Database,
  id: string,
): Promise<ActorRecord | null> {
  return (
    (await orm(db).select().from(actors).where(eq(actors.id, id)).get()) ?? null
  );
}

export async function findActorByUri(
  db: D1Database,
  uri: string,
): Promise<ActorRecord | null> {
  return (
    (await orm(db).select().from(actors).where(eq(actors.uri, uri)).get()) ??
    null
  );
}

export async function findActorsByIds(
  db: D1Database,
  ids: string[],
): Promise<ActorRecord[]> {
  if (ids.length === 0) return [];
  const client = orm(db);
  const rows = await batchRows<ActorRecord>(
    db,
    chunk(ids).map((part) =>
      client.select().from(actors).where(inArray(actors.id, part)),
    ),
  );
  return rows.flat();
}

export async function findLocalActorByUsername(
  db: D1Database,
  username: string,
): Promise<ActorRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(actors)
      .where(
        and(isNotNull(actors.user_id), eq(actors.preferred_username, username)),
      )
      .get()) ?? null
  );
}

export async function findActorByHandle(
  db: D1Database,
  username: string,
  domain: string | null,
): Promise<ActorRecord | null> {
  if (domain == null) {
    return await findLocalActorByUsername(db, username);
  }
  return (
    (await orm(db)
      .select()
      .from(actors)
      .where(
        and(eq(actors.preferred_username, username), eq(actors.domain, domain)),
      )
      .get()) ?? null
  );
}

export async function findLocalActorByUserId(
  db: D1Database,
  userId: string,
): Promise<ActorRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(actors)
      .where(eq(actors.user_id, userId))
      .get()) ?? null
  );
}

export async function countKnownDomains(db: D1Database): Promise<number> {
  const row = await orm(db)
    .select({ count: sql<number>`count(distinct ${actors.domain})` })
    .from(actors)
    .where(isNotNull(actors.domain))
    .get();
  return row?.count ?? 0;
}

export interface LocalActorInput {
  id: string;
  user_id: string;
  preferred_username: string;
  uri: string;
  url: string;
  name: string;
  summary: string;
  inbox_url: string;
  outbox_url: string;
  followers_url: string;
  following_url: string;
  liked_url: string;
  featured_url: string;
  created_at: string;
  updated_at: string;
}

/**
 * Creates or refreshes the actor row for a local user. The row id is the
 * user id, so posts can keep a stable foreign key even if the origin moves.
 */
export async function upsertLocalActor(
  db: D1Database,
  actor: LocalActorInput,
): Promise<ActorRecord> {
  await orm(db)
    .insert(actors)
    .values({
      ...actor,
      type: "Person",
      domain: null,
    })
    .onConflictDoUpdate({
      target: actors.user_id,
      set: {
        preferred_username: actor.preferred_username,
        uri: actor.uri,
        url: actor.url,
        name: actor.name,
        summary: actor.summary,
        inbox_url: actor.inbox_url,
        outbox_url: actor.outbox_url,
        followers_url: actor.followers_url,
        following_url: actor.following_url,
        liked_url: actor.liked_url,
        featured_url: actor.featured_url,
        updated_at: actor.updated_at,
      },
    });

  const stored = await findLocalActorByUserId(db, actor.user_id);
  if (stored == null) {
    throw new Error(`failed to store local actor for user ${actor.user_id}`);
  }
  return stored;
}

export interface RemoteActorInput {
  id: string;
  preferred_username: string;
  domain: string;
  uri: string;
  created_at: string;
  updated_at: string;
  /** Profile fields, filled in when the actor document is fetched. */
  name?: string | null;
  summary?: string | null;
  url?: string | null;
  inbox_url?: string | null;
  shared_inbox_url?: string | null;
  followers_url?: string | null;
  following_url?: string | null;
  outbox_url?: string | null;
  liked_url?: string | null;
  icon_url?: string | null;
  image_url?: string | null;
  fields?: ProfileField[];
  is_locked?: boolean;
  birthday?: string | null;
}

/**
 * Stores or updates a remote actor. Profile fields are optional; the inbox
 * handlers supply them when they fetch the actor document.
 */
export async function upsertRemoteActor(
  db: D1Database,
  actor: RemoteActorInput,
): Promise<ActorRecord> {
  const profile = {
    ...(actor.name !== undefined
      ? { name: actor.name ?? actor.preferred_username }
      : {}),
    ...(actor.summary !== undefined ? { summary: actor.summary ?? "" } : {}),
    ...(actor.url !== undefined ? { url: actor.url } : {}),
    ...(actor.inbox_url !== undefined ? { inbox_url: actor.inbox_url } : {}),
    ...(actor.shared_inbox_url !== undefined
      ? { shared_inbox_url: actor.shared_inbox_url }
      : {}),
    ...(actor.followers_url !== undefined
      ? { followers_url: actor.followers_url }
      : {}),
    ...(actor.following_url !== undefined
      ? { following_url: actor.following_url }
      : {}),
    ...(actor.outbox_url !== undefined ? { outbox_url: actor.outbox_url } : {}),
    ...(actor.liked_url !== undefined ? { liked_url: actor.liked_url } : {}),
    ...(actor.icon_url !== undefined ? { icon_url: actor.icon_url } : {}),
    ...(actor.image_url !== undefined ? { image_url: actor.image_url } : {}),
    ...(actor.fields !== undefined ? { fields: actor.fields } : {}),
    ...(actor.is_locked !== undefined
      ? { is_locked: actor.is_locked ? 1 : 0 }
      : {}),
    ...(actor.birthday !== undefined ? { birthday: actor.birthday } : {}),
  };

  await orm(db)
    .insert(actors)
    .values({
      id: actor.id,
      type: "Person",
      preferred_username: actor.preferred_username,
      domain: actor.domain,
      uri: actor.uri,
      url: actor.url ?? actor.uri,
      name: actor.name ?? actor.preferred_username,
      summary: actor.summary ?? "",
      inbox_url: actor.inbox_url ?? null,
      shared_inbox_url: actor.shared_inbox_url ?? null,
      followers_url: actor.followers_url ?? null,
      following_url: actor.following_url ?? null,
      outbox_url: actor.outbox_url ?? null,
      liked_url: actor.liked_url ?? null,
      icon_url: actor.icon_url ?? null,
      image_url: actor.image_url ?? null,
      fields: actor.fields ?? [],
      is_locked: actor.is_locked ? 1 : 0,
      birthday: actor.birthday ?? null,
      created_at: actor.created_at,
      updated_at: actor.updated_at,
    })
    .onConflictDoUpdate({
      target: actors.uri,
      set: {
        preferred_username: actor.preferred_username,
        domain: actor.domain,
        updated_at: actor.updated_at,
        ...profile,
      },
    });

  const stored = await findActorByUri(db, actor.uri);
  if (stored == null) {
    throw new Error(`failed to store remote actor ${actor.uri}`);
  }
  return stored;
}

export async function updateActorProfile(
  db: D1Database,
  actorId: string,
  values: {
    name?: string;
    summary?: string;
    iconUrl?: string | null;
    imageUrl?: string | null;
    now: string;
  },
): Promise<void> {
  const set: Record<string, unknown> = { updated_at: values.now };
  if (values.name != null) set.name = values.name;
  if (values.summary != null) set.summary = values.summary;
  if (values.iconUrl !== undefined) set.icon_url = values.iconUrl;
  if (values.imageUrl !== undefined) set.image_url = values.imageUrl;
  await orm(db).update(actors).set(set).where(eq(actors.id, actorId));
}
