import { ulid } from "ulid";

import {
  sendAnnounce,
  sendFollow,
  sendLike,
  sendUndoAnnounce,
  sendUndoLike,
  sendUnfollow,
} from "../ap/outbound.ts";
import { findActorById, type ActorRecord } from "../db/tables/actors.ts";
import {
  findFollowBetween,
  deleteFollowBetween,
  upsertFollow,
} from "../db/tables/follows.ts";
import { createNotification } from "./notifications.ts";
import { findPostById, type PostRecord } from "../db/tables/posts.ts";
import type { AnnounceRecord } from "../db/tables/announces.ts";
import {
  addAnnounce,
  findAnnounce,
  removeAnnounce,
} from "../db/tables/announces.ts";
import { addFavourite, removeFavourite } from "../db/tables/favourites.ts";
import { addBookmark, removeBookmark } from "../db/tables/bookmarks.ts";
import type { UserRecord } from "../db/tables/users.ts";
import { runWithBackground, type Background } from "../lib/background.ts";
import type { Env } from "../env.ts";

/**
 * Local interactions: favourites, boosts, bookmarks, and follows.
 *
 * Each function writes the local row first and then queues the ActivityPub
 * activity. Notifications are only created when the recipient is a local user.
 */

function notificationId(): string {
  return ulid();
}

// TODO: mention notifications are not generated; only follow, favourite,
// reblog, and reaction reach this function.
async function notifyAuthor(
  env: Env,
  type: "favourite" | "reblog" | "reaction",
  post: PostRecord,
  actor: ActorRecord,
  now: string,
  reaction?: string,
): Promise<void> {
  const author = await findActorById(env.DB, post.actor_id);
  if (author?.user_id == null) return;
  if (author.user_id === actor.user_id) return;
  await createNotification(env, {
    id: notificationId(),
    userId: author.user_id,
    actorId: actor.id,
    type,
    postId: post.id,
    reaction: reaction ?? null,
    createdAt: now,
  });
}

export interface InteractionOptions {
  background?: Background;
}

export async function favouritePost(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  post: PostRecord,
  options: { notify?: boolean; background?: Background } = {},
): Promise<{ created: boolean; uri: string }> {
  const now = new Date().toISOString();
  const uri = `${origin}/users/${encodeURIComponent(user.username)}/activities/${ulid()}`;
  const created = await addFavourite(env.DB, {
    id: ulid(),
    actorId: actor.id,
    postId: post.id,
    uri,
    createdAt: now,
  });
  if (created) {
    await runWithBackground(
      options.background,
      async () => {
        if (options.notify !== false) {
          await notifyAuthor(env, "favourite", post, actor, now);
        }
        const author = await findActorById(env.DB, post.actor_id);
        if (author != null) {
          await sendLike(env, origin, user, actor, post, author, uri);
        }
      },
      "favourite side effects",
    );
  }
  return { created, uri };
}

export async function unfavouritePost(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  post: PostRecord,
  options: InteractionOptions = {},
): Promise<boolean> {
  const existing = await removeFavourite(env.DB, actor.id, post.id);
  if (existing == null) return false;
  await runWithBackground(
    options.background,
    async () => {
      const author = await findActorById(env.DB, post.actor_id);
      if (author != null && author.domain != null) {
        await sendUndoLike(
          env,
          origin,
          user,
          actor,
          post,
          author,
          existing.uri,
        );
      }
    },
    "unfavourite side effects",
  );
  return true;
}

export async function reblogPost(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  post: PostRecord,
  options: InteractionOptions = {},
): Promise<{ created: boolean; announce: AnnounceRecord; uri: string } | null> {
  const now = new Date().toISOString();
  const uri = `${origin}/users/${encodeURIComponent(user.username)}/activities/${ulid()}`;
  const inserted = await addAnnounce(env.DB, {
    id: ulid(),
    actorId: actor.id,
    postId: post.id,
    uri,
    createdAt: now,
  });
  const announce = inserted ?? (await findAnnounce(env.DB, actor.id, post.id));
  if (announce == null) return null;
  if (inserted != null) {
    await runWithBackground(
      options.background,
      async () => {
        await notifyAuthor(env, "reblog", post, actor, now);
        const author = await findActorById(env.DB, post.actor_id);
        if (author != null) {
          await sendAnnounce(env, origin, user, actor, post, author, uri);
        }
      },
      "reblog side effects",
    );
  }
  return { created: inserted != null, announce, uri };
}

export async function unreblogPost(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  post: PostRecord,
  options: InteractionOptions = {},
): Promise<boolean> {
  const existing = await removeAnnounce(env.DB, actor.id, post.id);
  if (existing == null) return false;
  await runWithBackground(
    options.background,
    async () => {
      const author = await findActorById(env.DB, post.actor_id);
      if (author != null && author.domain != null) {
        await sendUndoAnnounce(
          env,
          origin,
          user,
          actor,
          post,
          author,
          existing.uri,
        );
      }
    },
    "unreblog side effects",
  );
  return true;
}

export async function bookmarkPost(
  env: Env,
  user: UserRecord,
  postId: string,
): Promise<void> {
  await addBookmark(env.DB, {
    userId: user.id,
    postId,
    createdAt: new Date().toISOString(),
  });
}

export async function unbookmarkPost(
  env: Env,
  user: UserRecord,
  postId: string,
): Promise<void> {
  await removeBookmark(env.DB, user.id, postId);
}

// TODO: re-following regenerates the notification and resets accepted state.
export async function followActor(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  target: ActorRecord,
): Promise<void> {
  const now = new Date().toISOString();
  const local = target.domain == null;
  const uri = `${origin}/users/${encodeURIComponent(user.username)}/activities/${ulid()}`;
  await upsertFollow(env.DB, {
    id: ulid(),
    follower_id: actor.id,
    followee_id: target.id,
    state: local ? "accepted" : "pending",
    uri,
    created_at: now,
    accepted_at: local ? now : null,
  });

  if (local && target.user_id != null) {
    await createNotification(env, {
      id: notificationId(),
      userId: target.user_id,
      actorId: actor.id,
      type: "follow",
      postId: null,
      createdAt: now,
    });
  } else {
    await sendFollow(env, origin, user, actor, target);
  }
}

export async function unfollowActor(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  target: ActorRecord,
): Promise<void> {
  const existing = await findFollowBetween(env.DB, actor.id, target.id);
  await deleteFollowBetween(env.DB, actor.id, target.id);
  if (target.domain != null) {
    await sendUnfollow(env, origin, user, actor, target, existing?.uri ?? null);
  }
}

export async function findTargetPost(
  env: Env,
  postId: string,
): Promise<PostRecord | null> {
  const post = await findPostById(env.DB, postId);
  if (post == null || post.deleted_at != null) return null;
  return post;
}

export async function setNoteReaction(
  env: Env,
  user: UserRecord,
  actor: ActorRecord,
  post: PostRecord,
  reaction: string,
  options: InteractionOptions = {},
): Promise<boolean> {
  const { findReaction, setReaction } =
    await import("../db/tables/emoji-reactions.ts");
  const existing = await findReaction(env.DB, post.id, actor.id);
  if (existing?.reaction === reaction) return false;
  const now = new Date().toISOString();
  await setReaction(env.DB, {
    id: ulid(),
    postId: post.id,
    actorId: actor.id,
    reaction,
    createdAt: now,
  });
  if (actor.user_id !== post.actor_id) {
    await runWithBackground(
      options.background,
      () => notifyAuthor(env, "reaction", post, actor, now, reaction),
      "reaction notification",
    );
  }
  return true;
}

export async function clearNoteReaction(
  env: Env,
  actor: ActorRecord,
  post: PostRecord,
): Promise<boolean> {
  const { deleteReaction } = await import("../db/tables/emoji-reactions.ts");
  return await deleteReaction(env.DB, post.id, actor.id);
}
