import {
  Announce,
  Create,
  Hashtag,
  Mention,
  Note,
  PUBLIC_COLLECTION,
  Tombstone,
} from "@fedify/vocab";

import type { ActorRecord } from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import type { NoteTag } from "./tags.ts";

export function actorUri(actor: ActorRecord, origin: string): string {
  return (
    actor.uri ??
    `${origin}/users/${encodeURIComponent(actor.preferred_username)}`
  );
}

export function followersUri(actor: ActorRecord, origin: string): string {
  return actor.followers_url ?? `${actorUri(actor, origin)}/followers`;
}

export interface Audience {
  to: URL;
  cc?: URL;
}

/**
 * Audience for a post's `Create` and for an `Announce` of it.
 *
 * `direct` has no recipient model yet, so the audience is a placeholder; the
 * outbound path refuses to broadcast direct posts until mentions are stored.
 * TODO: derive the audience from mention / specified recipients.
 */
export function postAudience(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
): Audience {
  const followers = new URL(followersUri(actor, origin));
  switch (post.visibility) {
    case "unlisted":
      return { to: followers, cc: PUBLIC_COLLECTION };
    case "followers":
      return { to: followers };
    case "direct":
      return { to: followers };
    default:
      return { to: PUBLIC_COLLECTION, cc: followers };
  }
}

export function postToNote(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
  noteTags: readonly NoteTag[] = [],
): Note {
  const audience = postAudience(post, actor, origin);
  return new Note({
    id: new URL(post.uri),
    attribution: new URL(actorUri(actor, origin)),
    content: post.content_html,
    summary: post.summary,
    sensitive: post.sensitive === 1,
    url: new URL(post.url ?? post.uri),
    published: Temporal.Instant.from(post.published_at),
    updated: post.edited_at ? Temporal.Instant.from(post.edited_at) : null,
    replyTarget:
      post.in_reply_to_uri == null ? null : new URL(post.in_reply_to_uri),
    tags: noteTags.map((tag) =>
      tag.kind === "mention"
        ? new Mention({ href: new URL(tag.href), name: tag.name })
        : new Hashtag({ href: new URL(tag.href), name: tag.name }),
    ),
    to: audience.to,
    cc: audience.cc ?? null,
  });
}

export function postToCreate(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
  noteTags: readonly NoteTag[] = [],
): Create {
  const audience = postAudience(post, actor, origin);
  return new Create({
    id: new URL(`${actorUri(actor, origin)}/activities/${post.id}`),
    actor: new URL(actorUri(actor, origin)),
    object: postToNote(post, actor, origin, noteTags),
    published: Temporal.Instant.from(post.published_at),
    to: audience.to,
    cc: audience.cc ?? null,
  });
}

/** `Announce` of a local post, with the same audience as the original. */
export function postToAnnounce(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
  announceUri: string,
): Announce {
  const audience = postAudience(post, actor, origin);
  return new Announce({
    id: new URL(announceUri),
    actor: new URL(actorUri(actor, origin)),
    object: new URL(post.uri),
    to: audience.to,
    cc: audience.cc ?? null,
  });
}

export function postToTombstone(post: PostRecord): Tombstone {
  return new Tombstone({
    id: new URL(post.uri),
    deleted: Temporal.Instant.from(post.deleted_at ?? post.updated_at),
  });
}
