import { ulid } from "ulid";

import { findActorById, type ActorRecord } from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import { findUserByUsername, type UserRecord } from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import { createNotifications } from "./notifications.ts";

/**
 * Local notifications for a newly created note.
 *
 * `reply` and `quote` point at the new note so the client can render it. A
 * mentioned user gets `mention` unless they already received a stronger
 * notification for the same note. Remote recipients are not notified here;
 * the inbox side is still a TODO.
 */

const MENTION_PATTERN =
  /(?<![A-Za-z0-9_@])@([A-Za-z0-9_]+)(?:@([A-Za-z0-9.-]+))?/g;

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

  const host = new URL(origin).host;
  const text = note.content_source ?? "";
  for (const match of text.matchAll(MENTION_PATTERN)) {
    const username = match[1]?.toLowerCase();
    if (username == null) continue;
    const domain = match[2]?.toLowerCase();
    if (domain != null && domain !== host) continue;
    const user = await findUserByUsername(env.DB, username);
    if (user != null) await notify(user.id, "mention");
  }
  await createNotifications(env, pending);
}
