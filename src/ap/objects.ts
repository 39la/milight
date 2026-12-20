import {
  Announce,
  Create,
  Document,
  Emoji,
  EmojiReact,
  Hashtag,
  Image,
  Mention,
  Note,
  Question,
  PUBLIC_COLLECTION,
  Tombstone,
  Undo,
} from "@fedify/vocab";

import type { ActorRecord } from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import type { NoteAttachment } from "./attachments.ts";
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
 * A `direct` note has no public audience; its recipients are the actors in
 * `visible_actor_ids`, and the delivery path addresses their inboxes. The
 * empty audience here keeps a direct note from ever falling back to followers.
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
      // Direct activities are addressed to one recipient at a time by the
      // delivery path; a self-addressed fallback keeps this document from
      // ever advertising the followers collection.
      return { to: new URL(actorUri(actor, origin)) };
    default:
      return { to: PUBLIC_COLLECTION, cc: followers };
  }
}

export function postToNote(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
  noteTags: readonly NoteTag[] = [],
  noteAttachments: readonly NoteAttachment[] = [],
  quoteUri: string | null = null,
  audience: Audience = postAudience(post, actor, origin),
): Note {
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
    quote: quoteUri == null ? null : new URL(quoteUri),
    quoteUrl: quoteUri == null ? null : new URL(quoteUri),
    attachments: noteAttachments.map((file) => {
      const values = {
        url: new URL(file.url),
        mediaType: file.mediaType,
        name: file.name,
        width: file.width,
        height: file.height,
        sensitive: file.isSensitive,
      };
      return file.mediaType.startsWith("image/")
        ? new Image(values)
        : new Document(values);
    }),
    tags: noteTags.map((tag) => {
      if (tag.kind === "mention") {
        return new Mention({ href: new URL(tag.href), name: tag.name });
      }
      if (tag.kind === "emoji") {
        return new Emoji({
          name: tag.name,
          icon:
            tag.iconUrl == null
              ? null
              : new Image({ url: new URL(tag.iconUrl) }),
        });
      }
      return new Hashtag({ href: new URL(tag.href), name: tag.name });
    }),
    to: audience.to,
    cc: audience.cc ?? null,
  });
}

export function postToObject(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
  noteTags: readonly NoteTag[] = [],
  noteAttachments: readonly NoteAttachment[] = [],
  quoteUri: string | null = null,
  audience: Audience = postAudience(post, actor, origin),
): Note | Question {
  if (post.poll == null) {
    return postToNote(
      post,
      actor,
      origin,
      noteTags,
      noteAttachments,
      quoteUri,
      audience,
    );
  }
  const choices = post.poll.choices.map((text) => new Note({ name: text }));
  return new Question({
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
    quote: quoteUri == null ? null : new URL(quoteUri),
    quoteUrl: quoteUri == null ? null : new URL(quoteUri),
    endTime:
      post.poll.expiresAt == null
        ? null
        : Temporal.Instant.from(new Date(post.poll.expiresAt).toISOString()),
    exclusiveOptions: post.poll.multiple ? [] : choices,
    inclusiveOptions: post.poll.multiple ? choices : [],
    attachments: noteAttachments.map((file) => {
      const values = {
        url: new URL(file.url),
        mediaType: file.mediaType,
        name: file.name,
        width: file.width,
        height: file.height,
        sensitive: file.isSensitive,
      };
      return file.mediaType.startsWith("image/")
        ? new Image(values)
        : new Document(values);
    }),
    tags: noteTags.map((tag) => {
      if (tag.kind === "mention") {
        return new Mention({ href: new URL(tag.href), name: tag.name });
      }
      if (tag.kind === "emoji") {
        return new Emoji({
          name: tag.name,
          icon:
            tag.iconUrl == null
              ? null
              : new Image({ url: new URL(tag.iconUrl) }),
        });
      }
      return new Hashtag({ href: new URL(tag.href), name: tag.name });
    }),
    to: audience.to,
    cc: audience.cc ?? null,
  });
}

export function postToCreate(
  post: PostRecord,
  actor: ActorRecord,
  origin: string,
  noteTags: readonly NoteTag[] = [],
  noteAttachments: readonly NoteAttachment[] = [],
  quoteUri: string | null = null,
  audience: Audience = postAudience(post, actor, origin),
): Create {
  return new Create({
    id: new URL(`${actorUri(actor, origin)}/activities/${post.id}`),
    actor: new URL(actorUri(actor, origin)),
    object: postToObject(
      post,
      actor,
      origin,
      noteTags,
      noteAttachments,
      quoteUri,
      audience,
    ),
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

/** Outbound Misskey `EmojiReact` for a remote note. */
export function emojiReactActivity(
  actor: ActorRecord,
  post: PostRecord,
  reaction: string,
  uri: string,
  origin: string,
  to: URL,
): EmojiReact {
  return new EmojiReact({
    id: new URL(uri),
    actor: new URL(actorUri(actor, origin)),
    object: new URL(post.uri),
    content: reaction,
    to,
  });
}

/** `Undo` of an earlier {@link EmojiReact}. */
export function undoEmojiReactActivity(
  actor: ActorRecord,
  post: PostRecord,
  reaction: string,
  reactUri: string,
  undoUri: string,
  origin: string,
  to: URL,
): Undo {
  const actorId = new URL(actorUri(actor, origin));
  return new Undo({
    id: new URL(undoUri),
    actor: actorId,
    object: new EmojiReact({
      id: new URL(reactUri),
      actor: actorId,
      object: new URL(post.uri),
      content: reaction,
    }),
    to,
  });
}

export function postToTombstone(post: PostRecord): Tombstone {
  return new Tombstone({
    id: new URL(post.uri),
    deleted: Temporal.Instant.from(post.deleted_at ?? post.updated_at),
  });
}
