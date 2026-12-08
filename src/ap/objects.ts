import { Create, Note, PUBLIC_COLLECTION, Tombstone } from "@fedify/vocab";

import type { ActorRecord } from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";

export function actorUri(actor: ActorRecord, origin: string): string {
  return (
    actor.uri ??
    `${origin}/users/${encodeURIComponent(actor.preferred_username)}`
  );
}

export function followersUri(actor: ActorRecord, origin: string): string {
  return actor.followers_url ?? `${actorUri(actor, origin)}/followers`;
}

interface Audience {
  to: URL;
  cc?: URL;
}

function noteAudience(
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
): Note {
  const audience = noteAudience(post, actor, origin);
  return new Note({
    id: new URL(post.uri),
    attribution: new URL(actorUri(actor, origin)),
    content: post.content_html,
    summary: post.summary,
    sensitive: post.sensitive === 1,
    url: new URL(post.url ?? post.uri),
    published: Temporal.Instant.from(post.published_at),
    updated: post.edited_at ? Temporal.Instant.from(post.edited_at) : null,
    to: audience.to,
    cc: audience.cc ?? null,
  });
}

export function postToCreate(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
): Create {
  const audience = noteAudience(post, actor, origin);
  return new Create({
    id: new URL(`${actorUri(actor, origin)}/activities/${post.id}`),
    actor: new URL(actorUri(actor, origin)),
    object: postToNote(post, actor, origin),
    published: Temporal.Instant.from(post.published_at),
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
