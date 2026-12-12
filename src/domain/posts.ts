import { and, eq, isNull } from "drizzle-orm";
import { ulid } from "ulid";

import { orm } from "../db/client.ts";
import { posts } from "../db/schema.ts";
import {
  findActorByHandle,
  findActorsByIds,
  type ActorRecord,
} from "../db/tables/actors.ts";
import {
  findPostByUri,
  updatePostContent,
  type PostRecord,
} from "../db/tables/posts.ts";
import { insertPostWithRelations } from "../db/writes/post-create.ts";
import { deleteNotificationsByPostId } from "../db/tables/notifications.ts";
import {
  deletePostTags,
  extractTags,
  insertPostTags,
} from "../db/tables/tags.ts";
import { findUserByUsername, type UserRecord } from "../db/tables/users.ts";
import { escapeHtml } from "../lib/html.ts";
import { ensureLocalActor } from "./actors.ts";
import { parseMentions } from "./mentions.ts";

export const MAX_NOTE_CHARS = 3000;

export type Visibility = "public" | "unlisted" | "followers" | "direct";

export interface CreateLocalPostInput {
  content: string;
  visibility?: Visibility;
  summary?: string;
  sensitive?: boolean;
  language?: string;
  inReplyToUri?: string;
  renoteId?: string;
  fileIds?: string[];
  /** Misskey `localOnly`: never deliver this note over ActivityPub. */
  localOnly?: boolean;
  /** Actor ids that may read a `direct` (Misskey `specified`) note. */
  visibleActorIds?: string[];
  reactionAcceptance?: string | null;
  noExtractMentions?: boolean;
  noExtractHashtags?: boolean;
  poll?: import("../db/schema.ts").PollPayload | null;
}

const VISIBILITIES: readonly Visibility[] = [
  "public",
  "unlisted",
  "followers",
  "direct",
];

export function isVisibility(value: unknown): value is Visibility {
  return (
    typeof value === "string" && VISIBILITIES.includes(value as Visibility)
  );
}

/** The ActivityStreams public collection, kept here to avoid a vocab import. */
export const PUBLIC_COLLECTION_URI =
  "https://www.w3.org/ns/activitystreams#Public";

/**
 * Maps an ActivityPub audience to the server's visibility vocabulary.
 * Without a followers collection URI, a non-public note is treated as direct.
 */
export function visibilityFromAudience(
  to: readonly string[],
  cc: readonly string[],
  followersUri: string | null,
): Visibility {
  if (to.includes(PUBLIC_COLLECTION_URI)) return "public";
  if (cc.includes(PUBLIC_COLLECTION_URI)) return "unlisted";
  if (
    followersUri != null &&
    (to.includes(followersUri) || cc.includes(followersUri))
  ) {
    return "followers";
  }
  return "direct";
}

/**
 * Plain text to sanitized HTML. Mentions, hashtags, and custom emoji are
 * parsed in a later milestone; for now only escaping and paragraphs matter.
 */
export function renderNoteHtml(source: string): string {
  return source
    .split(/\n{2,}/)
    .map(
      (paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`,
    )
    .join("");
}

export type PostValidationError = "empty_content" | "content_too_long";

export type CreateLocalPostResult =
  | { ok: true; post: PostRecord; actorUri: string }
  | { ok: false; reason: PostValidationError };

/**
 * Creates a local post and its actor row. Validation failures are part of the
 * result union so the route can pick the namespace-specific status code.
 */
async function resolveMentionActorUris(
  db: D1Database,
  origin: string,
  content: string,
  visibleActorIds: string[],
  author: ActorRecord,
): Promise<string[]> {
  const localHost = new URL(origin).host.toLowerCase();
  const uris = new Set<string>();
  for (const mention of parseMentions(content)) {
    if (mention.host == null || mention.host.toLowerCase() === localHost) {
      const user = await findUserByUsername(db, mention.username);
      if (user != null) {
        uris.add((await ensureLocalActor(db, user, origin)).uri ?? "");
      }
      continue;
    }
    const actor = await findActorByHandle(db, mention.username, mention.host);
    if (actor?.uri != null) uris.add(actor.uri);
  }
  for (const actor of await findActorsByIds(db, visibleActorIds)) {
    if (actor.uri != null) uris.add(actor.uri);
  }
  uris.delete(author.uri ?? "");
  uris.delete("");
  return [...uris];
}

export async function createLocalPost(
  db: D1Database,
  user: UserRecord,
  origin: string,
  input: CreateLocalPostInput,
  knownActor?: ActorRecord | null,
): Promise<CreateLocalPostResult> {
  if (input.content.trim() === "") {
    // Misskey allows a note whose body is empty when it carries media.
    if ((input.fileIds?.length ?? 0) === 0) {
      return { ok: false, reason: "empty_content" };
    }
  }
  if (Array.from(input.content).length > MAX_NOTE_CHARS) {
    return { ok: false, reason: "content_too_long" };
  }

  const actor = knownActor ?? (await ensureLocalActor(db, user, origin));
  if (actor.uri == null) {
    throw new Error(`local actor for ${user.username} has no URI`);
  }

  const id = ulid();
  const now = new Date().toISOString();
  const uri = `${origin}/users/${encodeURIComponent(user.username)}/statuses/${id}`;
  const visibility = input.visibility ?? "public";
  const parent =
    input.inReplyToUri == null
      ? null
      : await findPostByUri(db, input.inReplyToUri);

  const mentionActorUris = input.noExtractMentions
    ? []
    : await resolveMentionActorUris(
        db,
        origin,
        input.content,
        input.visibleActorIds ?? [],
        actor,
      );
  const post = await insertPostWithRelations(
    db,
    {
      id,
      actor_id: actor.id,
      uri,
      url: uri,
      type: "Note",
      content_html: renderNoteHtml(input.content),
      content_source: input.content === "" ? null : input.content,
      summary: input.summary ?? null,
      sensitive: input.sensitive ? 1 : 0,
      visibility,
      local_only: input.localOnly ? 1 : 0,
      visible_actor_ids: input.visibleActorIds ?? [],
      reaction_acceptance: input.reactionAcceptance ?? null,
      poll: input.poll ?? null,
      language: input.language ?? null,
      published_at: now,
      in_reply_to_id: parent?.id ?? null,
      in_reply_to_uri: input.inReplyToUri ?? null,
      renote_id: input.renoteId ?? null,
      raw_json: null,
      is_local: 1,
      created_at: now,
      updated_at: now,
    },
    input.noExtractHashtags ? [] : extractTags(input.content),
    input.fileIds ?? [],
    mentionActorUris,
  );

  return { ok: true, post, actorUri: actor.uri };
}

export async function deleteLocalPost(
  db: D1Database,
  id: string,
  actorId: string,
  now = new Date().toISOString(),
): Promise<PostRecord | null> {
  const deleted = await orm(db)
    .update(posts)
    .set({ deleted_at: now, updated_at: now })
    .where(
      and(
        eq(posts.id, id),
        eq(posts.actor_id, actorId),
        isNull(posts.deleted_at),
      ),
    )
    .returning()
    .get();
  if (deleted == null) return null;
  await deleteNotificationsByPostId(db, id);
  return deleted;
}

export interface EditLocalPostInput {
  content: string;
  /** `undefined` keeps the current value; a string replaces it. */
  summary?: string;
  /** `undefined` keeps the current value. */
  sensitive?: boolean;
  language?: string;
}

export type EditLocalPostResult =
  | { ok: true; post: PostRecord }
  | { ok: false; reason: "not_found" | PostValidationError };

/**
 * Updates the body of a local post. Ownership and validation are part of the
 * result union so the route only maps reasons to HTTP.
 */
export async function editLocalPost(
  db: D1Database,
  id: string,
  actorId: string,
  input: EditLocalPostInput,
): Promise<EditLocalPostResult> {
  if (input.content.trim() === "") {
    return { ok: false, reason: "empty_content" };
  }
  if (Array.from(input.content).length > MAX_NOTE_CHARS) {
    return { ok: false, reason: "content_too_long" };
  }

  const existing = await orm(db)
    .select({
      actor_id: posts.actor_id,
      summary: posts.summary,
      sensitive: posts.sensitive,
    })
    .from(posts)
    .where(eq(posts.id, id))
    .get();
  if (existing == null || existing.actor_id !== actorId) {
    return { ok: false, reason: "not_found" };
  }

  const updated = await updatePostContent(db, id, {
    content_html: renderNoteHtml(input.content),
    content_source: input.content,
    summary: input.summary === undefined ? existing.summary : input.summary,
    sensitive:
      input.sensitive === undefined
        ? existing.sensitive
        : input.sensitive
          ? 1
          : 0,
    updated_at: new Date().toISOString(),
  });
  if (updated == null) return { ok: false, reason: "not_found" };
  await deletePostTags(db, id);
  await insertPostTags(db, id, extractTags(input.content));
  return { ok: true, post: updated };
}
