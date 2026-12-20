// SPDX-License-Identifier: AGPL-3.0-or-later

import { ulid } from "ulid";
import {
  Note,
  Question,
  type Actor,
  type Object as APObject,
} from "@fedify/vocab";

import { findActorByUri, type ActorRecord } from "../db/tables/actors.ts";
import {
  findPostByUri,
  insertPost,
  type PostRecord,
} from "../db/tables/posts.ts";
import { ensureRemoteActor } from "../domain/actors.ts";
import type { Env } from "../env.ts";
import {
  parseRemoteActor,
  parseRemoteActorEmojis,
  parseRemoteNote,
} from "./parse.ts";
import { upsertRemoteEmojis } from "../db/tables/remote-emojis.ts";
import { invalidateFedifyReadCache } from "./kv-cache.ts";

/**
 * Remote object resolution and persistence.
 *
 * Fedify performs WebFinger (`acct:`) and object fetches; this module owns the
 * local side effects (actor / post rows) so the API facades do not need to
 * know about ActivityPub classes. `@fedify/vocab` is imported lazily: routes
 * that only serve local data must not load the federation bundle.
 */

export type RemoteLookup = (identifier: string) => Promise<APObject | null>;

export type RemoteResolution =
  | { type: "actor"; actor: ActorRecord }
  | { type: "note"; actor: ActorRecord; post: PostRecord };

export interface ResolveOptions {
  /** Test seam; defaults to Fedify's `lookupObject()`. */
  lookup?: RemoteLookup;
}

function hostOf(uri: string): string | null {
  try {
    return new URL(uri).host;
  } catch {
    return null;
  }
}

function isPrivateHost(host: string): boolean {
  const value = host.toLowerCase();
  if (
    value === "localhost" ||
    value.endsWith(".localhost") ||
    value.endsWith(".local") ||
    value === "[::1]" ||
    value === "::1" ||
    value.startsWith("127.") ||
    value.startsWith("10.") ||
    value.startsWith("192.168.")
  ) {
    return true;
  }
  const match = /^172\.(\d+)\./.exec(value);
  if (match != null) {
    const second = Number(match[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

/** Rejects non-HTTP schemes and obvious internal targets before fetching. */
export function isResolvableIdentifier(identifier: string): boolean {
  const trimmed = identifier.trim();
  if (trimmed === "" || trimmed.length > 2_048) return false;

  const acctText = trimmed.startsWith("acct:")
    ? trimmed.slice("acct:".length)
    : trimmed;
  const acct = /^@?([^@\s]+)@([^@\s]+)$/.exec(acctText);
  if (acct != null) {
    return !isPrivateHost(acct[2]!);
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (url.username !== "" || url.password !== "") return false;
    return !isPrivateHost(url.hostname);
  } catch {
    return false;
  }
}

async function defaultLookup(env: Env, origin: string): Promise<RemoteLookup> {
  const { buildOutboundFederation } = await import("./federation-outbound.ts");
  const federation = await buildOutboundFederation(env);
  const ctx = federation.createContext(new URL(origin), env);
  return async (identifier) => {
    try {
      return await ctx.lookupObject(identifier);
    } catch (error) {
      console.warn("failed to resolve remote object", { identifier, error });
      return null;
    }
  };
}

async function persistActor(
  db: D1Database,
  object: Actor,
  now: string,
): Promise<ActorRecord | null> {
  const uri = object.id?.href;
  if (uri == null) return null;
  const actor = await ensureRemoteActor(
    db,
    uri,
    now,
    await parseRemoteActor(object),
  );
  if (actor?.domain != null) {
    await upsertRemoteEmojis(
      db,
      actor.domain,
      await parseRemoteActorEmojis(object),
      now,
    );
  }
  return actor;
}

async function persistNote(
  db: D1Database,
  object: Note | Question,
  lookup: RemoteLookup,
  vocab: typeof import("@fedify/vocab"),
  now: string,
): Promise<RemoteResolution | null> {
  const uri = object.id?.href;
  const actorUri = object.attributionId?.href;
  if (uri == null || actorUri == null) return null;
  if (hostOf(uri) == null || hostOf(uri) !== hostOf(actorUri)) return null;

  // The Note is already here; fetch the author only when the profile (and
  // especially its followers collection) is unknown.
  let actor = await findActorByUri(db, actorUri);
  if (actor == null || actor.inbox_url == null) {
    const actorObject = await lookup(actorUri);
    if (actorObject != null && vocab.isActor(actorObject)) {
      actor = (await persistActor(db, actorObject, now)) ?? actor;
    }
  }
  if (actor == null) {
    actor = await ensureRemoteActor(db, actorUri, now);
  }
  if (actor == null) return null;

  const existing = await findPostByUri(db, uri);
  if (existing != null) return { type: "note", actor, post: existing };

  if (!(object instanceof Note) && !(object instanceof Question)) {
    return null;
  }
  const note = await parseRemoteNote(object, {
    actorUri,
    followersUri: actor.followers_url,
    now,
  });
  if (note == null) return null;

  const replyParent =
    note.inReplyToUri == null
      ? null
      : await findPostByUri(db, note.inReplyToUri);

  const post = await insertPost(
    db,
    {
      id: ulid(),
      actor_id: actor.id,
      uri: note.uri,
      url: note.url,
      type: object instanceof Question ? "Question" : "Note",
      content_html: note.contentHtml,
      content_source: null,
      summary: note.summary,
      sensitive: note.sensitive ? 1 : 0,
      visibility: note.visibility,
      poll: note.poll,
      language: null,
      published_at: note.publishedAt,
      in_reply_to_id: replyParent?.id ?? null,
      in_reply_to_uri: note.inReplyToUri,
      renote_id: null,
      raw_json: note.rawJson,
      is_local: 0,
      created_at: now,
      updated_at: now,
    },
    { tags: note.tags, mentionActorUris: note.mentions },
  );

  return { type: "note", actor, post };
}

/**
 * Resolves an actor or Note by URI (`https://…`) or account
 * (`acct:user@host`) and stores it.
 */
export async function resolveRemote(
  env: Env,
  origin: string,
  identifier: string,
  options: ResolveOptions = {},
): Promise<RemoteResolution | null> {
  if (!isResolvableIdentifier(identifier)) return null;

  const vocab = await import("@fedify/vocab");
  const lookup = options.lookup ?? (await defaultLookup(env, origin));
  const object = await lookup(identifier);
  if (object == null) return null;

  const now = new Date().toISOString();
  if (vocab.isActor(object)) {
    const actor = await persistActor(env.DB, object, now);
    return actor == null ? null : { type: "actor", actor };
  }
  if (object instanceof vocab.Note) {
    return await persistNote(env.DB, object, lookup, vocab, now);
  }
  return null;
}

/** Resolves `username@host` through WebFinger and stores the actor. */
export async function resolveRemoteActorByAcct(
  env: Env,
  origin: string,
  username: string,
  host: string,
  options: ResolveOptions = {},
): Promise<ActorRecord | null> {
  const result = await resolveRemote(
    env,
    origin,
    `acct:${username}@${host}`,
    options,
  );
  return result?.type === "actor" ? result.actor : null;
}

/**
 * Force-refreshes a remote actor for the explicit profile refresh endpoint.
 * Fedify caches remote JSON-LD documents in its KV store for a few minutes;
 * remove just this actor's cached document before resolving it again.
 */
export async function refreshRemoteActor(
  env: Env,
  origin: string,
  uri: string,
): Promise<RemoteResolution | null> {
  const { WorkersD1KvStore } = await import("@fedify/cfworkers");
  const kv = new WorkersD1KvStore(env.DB, { initialized: true });
  const key = ["_fedify", "remoteDocument", uri] as const;
  await kv.delete(key);
  invalidateFedifyReadCache(env.DB, key);
  return await resolveRemote(env, origin, uri);
}
