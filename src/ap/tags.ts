// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  findActorByHandle,
  findLocalActorByUsername,
  type ActorRecord,
} from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import { findCustomEmoji } from "../db/tables/emojis.ts";
import { extractTags } from "../db/tables/tags.ts";
import { htmlToText } from "../lib/html.ts";
import type { Env } from "../env.ts";
import { isLocalMention, parseMentions } from "../domain/mentions.ts";

/**
 * ActivityPub `tag` entries for an outbound Note.
 *
 * Hashtags use the instance tag page. Mentions resolve to a local actor or an
 * already-known remote actor; an unknown remote mention is skipped for now.
 *
 * Unknown remote mentions are resolved through WebFinger. Custom emoji tags
 * only include local, federatable emoji.
 */
export interface NoteTag {
  kind: "mention" | "hashtag" | "emoji";
  name: string;
  href: string;
  /** Local custom emoji image URL, for `kind: "emoji"`. */
  iconUrl?: string;
}

export interface BuildNoteTagsOptions {
  /** Test seam for resolving an unknown remote mention. */
  resolveMention?: (
    username: string,
    host: string,
  ) => Promise<ActorRecord | null>;
}

export async function buildNoteTags(
  env: Env,
  post: PostRecord,
  origin: string,
  options: BuildNoteTagsOptions = {},
): Promise<NoteTag[]> {
  const text = post.content_source ?? htmlToText(post.content_html);
  const tags = new Map<string, NoteTag>();

  for (const hashtag of extractTags(text)) {
    const key = `hashtag:${hashtag}`;
    tags.set(key, {
      kind: "hashtag",
      name: `#${hashtag}`,
      href: `${origin}/tags/${encodeURIComponent(hashtag)}`,
    });
  }

  const resolveMention =
    options.resolveMention ??
    (async (username: string, host: string) => {
      const { resolveRemoteActorByAcct } = await import("./resolve.ts");
      return await resolveRemoteActorByAcct(env, origin, username, host);
    });

  const localHost = new URL(origin).host;
  for (const mention of parseMentions(text)) {
    let actor: ActorRecord | null;
    if (isLocalMention(mention, localHost)) {
      actor = await findLocalActorByUsername(env.DB, mention.username);
    } else if (mention.host == null) {
      actor = null;
    } else {
      actor = await findActorByHandle(env.DB, mention.username, mention.host);
      if (actor == null) {
        actor = await resolveMention(mention.username, mention.host);
      }
    }
    if (actor?.uri == null) continue;

    tags.set(`mention:${actor.uri}`, {
      kind: "mention",
      name:
        mention.host == null
          ? `@${mention.username}`
          : `@${mention.username}@${mention.host}`,
      href: actor.uri,
    });
  }

  for (const match of text.matchAll(/:([A-Za-z0-9_+-]+):/g)) {
    const name = match[1];
    if (name == null) continue;
    const emoji = await findCustomEmoji(env.DB, name);
    if (emoji == null || emoji.local_only === 1) continue;
    tags.set(`emoji:${name}`, {
      kind: "emoji",
      name: `:${name}:`,
      href: emoji.url,
      iconUrl: emoji.url,
    });
  }

  return [...tags.values()];
}
