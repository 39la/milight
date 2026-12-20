import { ulid } from "ulid";

import { orm } from "../../src/db/client.ts";
import { clearActorKeyPairsCache } from "../../src/ap/keys.ts";
import { clearFedifyReadCache } from "../../src/ap/kv-cache.ts";
import { clearTrendingTagsCache } from "../../src/db/tables/tags.ts";
import { clearUserChartsCache } from "../../src/db/read-models/charts.ts";
import {
  upsertRemoteActor,
  type ActorRecord,
} from "../../src/db/tables/actors.ts";
import { insertPost, type PostRecord } from "../../src/db/tables/posts.ts";
import {
  activities,
  actor_keys,
  actors,
  announces,
  apps,
  blocks,
  bookmarks,
  favourites,
  fedify_kv,
  fedify_kv_atomic,
  follows,
  invitations,
  login_sessions,
  markers,
  miauth_sessions,
  mutes,
  notifications,
  poll_votes,
  post_mentions,
  post_tags,
  reactions,
  posts,
  tokens,
  user_memos,
  users,
  webauthn_challenges,
  webauthn_credentials,
} from "../../src/db/schema.ts";
import { ensureLocalActor } from "../../src/domain/actors.ts";
import { clearInstanceStatsCache } from "../../src/db/read-models/instance-stats.ts";
import {
  findUserById,
  type NewUser,
  type UserRecord,
} from "../../src/db/tables/users.ts";
import { insertUserWithKeys } from "../../src/db/writes/registration.ts";

export const TEST_ORIGIN = "http://localhost:8787";

/**
 * Tables in child-to-parent order. D1 has foreign keys, so the order matters.
 */
const TABLES = [
  notifications,
  bookmarks,
  favourites,
  announces,
  poll_votes,
  post_mentions,
  post_tags,
  reactions,
  markers,
  blocks,
  mutes,
  activities,
  follows,
  user_memos,
  posts,
  actors,
  actor_keys,
  tokens,
  miauth_sessions,
  login_sessions,
  webauthn_challenges,
  webauthn_credentials,
  invitations,
  apps,
  fedify_kv,
  fedify_kv_atomic,
  users,
] as const;

/**
 * The Workers Vitest plugin in use does not isolate D1 storage per test, so
 * each test that writes must start from a clean slate.
 */
export async function resetDb(db: D1Database): Promise<void> {
  clearInstanceStatsCache();
  clearActorKeyPairsCache();
  clearFedifyReadCache();
  clearTrendingTagsCache();
  clearUserChartsCache();
  const client = orm(db);
  const statements = TABLES.map((table) => client.delete(table));
  await client.batch(
    statements as [
      (typeof statements)[number],
      ...(typeof statements)[number][],
    ],
  );
}

/**
 * Clears OAuth clients, grants, codes, and tokens from KV. The provider's
 * storage is not reset by {@link resetDb}, which only touches D1.
 */
export async function resetOAuthKv(kv: KVNamespace): Promise<void> {
  let cursor: string | undefined;
  do {
    const page = await kv.list(cursor == null ? {} : { cursor });
    await Promise.all(page.keys.map((key) => kv.delete(key.name)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor != null);
}

export interface SeedUserInput {
  username: string;
  displayName?: string;
  bio?: string;
  id?: string;
}

/**
 * Inserts a user without actor keys. Key generation imports `@fedify/fedify`,
 * which terminates the Vitest worker, so L2 tests seed the row directly. The
 * public read APIs do not need keys.
 */
export async function seedUser(
  db: D1Database,
  input: SeedUserInput,
): Promise<UserRecord> {
  const now = new Date().toISOString();
  const user: NewUser = {
    id: input.id ?? ulid(),
    username: input.username,
    display_name: input.displayName ?? input.username,
    bio: input.bio ?? "",
    created_at: now,
    updated_at: now,
  };
  await insertUserWithKeys(db, user, []);
  const stored = await findUserById(db, user.id);
  if (stored == null) throw new Error("seedUser: insert failed");
  return stored;
}

/** Creates the local actor row for a seeded user. */
export async function seedLocalActor(
  db: D1Database,
  user: UserRecord,
  origin = TEST_ORIGIN,
): Promise<ActorRecord> {
  return await ensureLocalActor(db, user, origin);
}

export interface SeedRemotePostInput {
  username: string;
  domain: string;
  content: string;
  visibility?: "public" | "unlisted" | "followers" | "direct";
  publishedAt?: string;
}

/** Seeds a remote actor and one post, for local/global timeline checks. */
export async function seedRemotePost(
  db: D1Database,
  input: SeedRemotePostInput,
): Promise<{ actor: ActorRecord; post: PostRecord }> {
  const now = new Date().toISOString();
  const actor = await upsertRemoteActor(db, {
    id: ulid(),
    preferred_username: input.username,
    domain: input.domain,
    uri: `https://${input.domain}/users/${input.username}`,
    created_at: now,
    updated_at: now,
  });

  const id = ulid();
  const uri = `${actor.uri}/statuses/${id}`;
  const post = await insertPost(db, {
    id,
    actor_id: actor.id,
    uri,
    url: uri,
    type: "Note",
    content_html: `<p>${input.content}</p>`,
    content_source: input.content,
    summary: null,
    sensitive: 0,
    visibility: input.visibility ?? "public",
    language: null,
    published_at: input.publishedAt ?? now,
    in_reply_to_uri: null,
    raw_json: null,
    is_local: 0,
    created_at: now,
    updated_at: now,
  });

  return { actor, post };
}

/**
 * Inserts a MiAuth-style access token directly. Tests that need an
 * authenticated Mastodon call use this instead of running the OAuth flow; the
 * provider still owns OAuth tokens in KV.
 */
export async function seedAccessToken(
  db: D1Database,
  userId: string,
  scopes = "read write follow",
): Promise<string> {
  const { generateToken, hashToken } = await import("../../src/lib/crypto.ts");
  const raw = generateToken();
  await orm(db)
    .insert(tokens)
    .values({
      id: ulid(),
      user_id: userId,
      token_hash: await hashToken(raw),
      token_prefix: raw.slice(0, 8),
      scopes,
      last_used_at: null,
      created_at: new Date().toISOString(),
    });
  return raw;
}
