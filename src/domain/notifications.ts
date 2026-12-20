import { publishNotification } from "../api/streaming.ts";
import {
  insertNotification,
  insertNotifications,
  type NewNotification,
  type NotificationRecord,
} from "../db/tables/notifications.ts";
import type { Env } from "../env.ts";
import { findLocalActorByUserId } from "../db/tables/actors.ts";
import { findFollowBetween } from "../db/tables/follows.ts";
import { findUserById } from "../db/tables/users.ts";

const CONFIG_KEY: Record<string, string> = {
  favourite: "reaction",
  reblog: "renote",
};

/** Applies Misskey's per-type notification receive config. */
async function notificationAllowed(
  env: Env,
  input: NewNotification,
): Promise<boolean> {
  const profile = await findUserById(env.DB, input.userId);
  if (profile == null) return true;
  const config = profile.notification_recieve_config;
  const value = config[CONFIG_KEY[input.type] ?? input.type];
  if (value == null || value.type === "all") return true;
  if (value.type === "never") return false;
  // User lists are not implemented yet, so no notifier can belong to one.
  // TODO: evaluate userListId membership when lists exist.
  if (value.type === "list") return false;
  const target = await findLocalActorByUserId(env.DB, input.userId);
  if (target == null) return true;
  // Misskey's "following" filter is from the recipient's perspective: the
  // recipient follows the notifier. "follower" is the reverse.
  const notifierFollowsRecipient = await findFollowBetween(
    env.DB,
    input.actorId,
    target.id,
  );
  const recipientFollowsNotifier = await findFollowBetween(
    env.DB,
    target.id,
    input.actorId,
  );
  const notifierIsFollower = notifierFollowsRecipient?.state === "accepted";
  const notifierIsFollowing = recipientFollowsNotifier?.state === "accepted";
  switch (value.type) {
    case "following":
      return notifierIsFollowing;
    case "follower":
      return notifierIsFollower;
    case "mutualFollow":
      return notifierIsFollowing && notifierIsFollower;
    case "followingOrFollower":
      return notifierIsFollowing || notifierIsFollower;
    default:
      return true;
  }
}

/**
 * Persist a notification and push it to the recipient's `main` stream.
 *
 * The insert is the source of truth; a streaming failure is logged inside
 * `publishNotification` and must not fail the API call that caused it.
 */
export async function createNotification(
  env: Env,
  input: NewNotification,
): Promise<NotificationRecord> {
  if (!(await notificationAllowed(env, input))) {
    return {
      id: input.id,
      user_id: input.userId,
      actor_id: input.actorId,
      type: input.type,
      post_id: input.postId,
      reaction: input.reaction ?? null,
      read_at: null,
      created_at: input.createdAt,
    };
  }
  const row = await insertNotification(env.DB, input);
  await publishNotification(env, row);
  return row;
}

/** Inserts a batch of notifications and publishes each one. */
export async function createNotifications(
  env: Env,
  inputs: NewNotification[],
): Promise<NotificationRecord[]> {
  const allowed: NewNotification[] = [];
  for (const input of inputs) {
    if (await notificationAllowed(env, input)) allowed.push(input);
  }
  const rows = await insertNotifications(env.DB, allowed);
  for (const row of rows) await publishNotification(env, row);
  return rows;
}
