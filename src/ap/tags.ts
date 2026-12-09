// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  findActorByHandle,
  findLocalActorByUsername,
} from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";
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
 * TODO: resolve unknown remote mentions through WebFinger, and add custom
 * emoji tags once the emoji federation model exists.
 */
export interface NoteTag {
  kind: "mention" | "hashtag";
  name: string;
  href: string;
}

export async function buildNoteTags(
  env: Env,
  post: PostRecord,
  origin: string,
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

  const localHost = new URL(origin).host;
  for (const mention of parseMentions(text)) {
    const actor = isLocalMention(mention, localHost)
      ? await findLocalActorByUsername(env.DB, mention.username)
      : mention.host == null
        ? null
        : await findActorByHandle(env.DB, mention.username, mention.host);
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

  return [...tags.values()];
}
