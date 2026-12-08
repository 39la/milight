import { ulid } from "ulid";

import {
  findActorByUri,
  findLocalActorByUserId,
  upsertLocalActor,
  upsertRemoteActor,
  type ActorRecord,
  type RemoteActorInput,
} from "../db/tables/actors.ts";
import type { UserRecord } from "../db/tables/users.ts";

function localActorBase(origin: string, username: string): string {
  return `${origin}/users/${encodeURIComponent(username)}`;
}

/**
 * Creates or refreshes the `actors` row for a local user. The actor id is the
 * user id, so existing posts keep a stable reference.
 */
export async function createLocalActor(
  db: D1Database,
  user: UserRecord,
  origin: string,
): Promise<ActorRecord> {
  const base = localActorBase(origin, user.username);
  const now = new Date().toISOString();
  return await upsertLocalActor(db, {
    id: user.id,
    user_id: user.id,
    preferred_username: user.username,
    uri: base,
    url: `${origin}/@${encodeURIComponent(user.username)}`,
    name: user.display_name || user.username,
    summary: user.bio,
    inbox_url: `${base}/inbox`,
    outbox_url: `${base}/outbox`,
    followers_url: `${base}/followers`,
    following_url: `${base}/following`,
    liked_url: `${base}/liked`,
    featured_url: `${base}/featured`,
    created_at: user.created_at,
    updated_at: now,
  });
}

export async function ensureLocalActor(
  db: D1Database,
  user: UserRecord,
  origin: string,
): Promise<ActorRecord> {
  const existing = await findLocalActorByUserId(db, user.id);
  if (existing != null && existing.uri != null) {
    return existing;
  }
  return await createLocalActor(db, user, origin);
}

function deriveUsername(uri: URL): string {
  const segments = uri.pathname.split("/").filter(Boolean);
  const last = segments.at(-1);
  if (last == null) return uri.host;
  const decoded = decodeURIComponent(last).replace(/^@/, "");
  return decoded === "" ? uri.host : decoded;
}

/**
 * Profile fields filled in when a remote actor document is available. They
 * are all optional so `ensureRemoteActor` can still create a minimal row from
 * a bare URI.
 */
export type RemoteActorProfile = Omit<
  RemoteActorInput,
  "id" | "domain" | "uri" | "created_at" | "updated_at" | "preferred_username"
> & { preferred_username?: string };

/**
 * Stores the smallest useful remote actor row from an activity. When a profile
 * is supplied (the inbox handlers fetch the actor document), it fills in the
 * display fields and inbox URLs as well.
 */
export async function ensureRemoteActor(
  db: D1Database,
  actorUri: string,
  now: string,
  profile?: RemoteActorProfile,
): Promise<ActorRecord | null> {
  let parsed: URL;
  try {
    parsed = new URL(actorUri);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  // Without a fetched profile there is nothing to update. Returning the
  // existing row also keeps a later minimal call from overwriting the real
  // preferredUsername with one derived from the URI.
  if (profile == null) {
    const existing = await findActorByUri(db, parsed.href);
    if (existing != null) return existing;
  }

  const { preferred_username, ...rest } = profile ?? {};
  return await upsertRemoteActor(db, {
    ...rest,
    id: ulid(),
    preferred_username: preferred_username ?? deriveUsername(parsed),
    domain: parsed.host,
    uri: parsed.href,
    created_at: now,
    updated_at: now,
  });
}
