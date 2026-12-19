import { ulid } from "ulid";

import { findActorById, type ActorRecord } from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import { findUserByUsername, type UserRecord } from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import { isLocalMention, parseMentions } from "./mentions.ts";
import { createNotifications } from "./notifications.ts";
import { canViewPost } from "./visibility.ts";

/**
 * Local notifications for a newly created note.
 *
 * `reply` and `quote` point at the new note so the client can render it. A
 * mentioned user gets `mention` unless they already received a stronger
 * notification for the same note. Remote recipients are not notified here;
 * the inbox side is still a TODO.
 */

export interface NoteNotificationTargets {
  replyTo?: PostRecord | null;
  quoteOf?: PostRecord | null;
}

export async function notifyNoteRecipients(
  env: Env,
  origin: string,
  author: UserRecord,
  actor: ActorRecord,
  note: PostRecord,
  targets: NoteNotificationTargets = {},
): Promise<void> {
  const notified = new Set<string>([author.id]);
  const pending: import("../db/tables/notifications.ts").NewNotification[] = [];

  const notify = async (
    userId: string,
    type: "reply" | "quote" | "mention",
  ) => {
    if (notified.has(userId)) return;
    // Local actor ids equal user ids. A mentioned/replied user who cannot
    // view the note must not receive a notification containing its content.
    if (!(await canViewPost(env.DB, note, userId))) return;
    notified.add(userId);
    pending.push({
      id: ulid(),
      userId,
      actorId: actor.id,
      type,
      postId: note.id,
      createdAt: note.published_at,
    });
  };

  const notifyPostAuthor = async (
    post: PostRecord | null | undefined,
    type: "reply" | "quote",
  ) => {
    if (post == null) return;
    const target = await findActorById(env.DB, post.actor_id);
    if (target?.user_id == null) return;
    await notify(target.user_id, type);
  };

  await notifyPostAuthor(targets.replyTo, "reply");
  await notifyPostAuthor(targets.quoteOf, "quote");

  if (note.visibility === "direct") {
    for (const actorId of note.visible_actor_ids) {
      const target = await findActorById(env.DB, actorId);
      if (target?.user_id != null) await notify(target.user_id, "mention");
    }
  }

  const host = new URL(origin).host;
  for (const mention of parseMentions(note.content_source ?? "")) {
    if (!isLocalMention(mention, host)) continue;
    const user = await findUserByUsername(env.DB, mention.username);
    if (user != null) await notify(user.id, "mention");
  }
  await createNotifications(env, pending);
}
