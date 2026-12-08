import type { Activity } from "@fedify/vocab";
import { ulid } from "ulid";

import type { ActorRecord } from "../db/tables/actors.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import type { Env } from "../env.ts";

/**
 * Outbound ActivityPub delivery.
 *
 * `@fedify/vocab` is imported lazily in every path: loading it in the Vitest
 * worker terminates the process (same constraint as `ap/keys.ts`), so this
 * module must stay importable from routes.
 *
 * Fedify queues the activity; the queue consumer performs the HTTP signing and
 * retries. Sending is best effort here: a missing remote inbox must not turn a
 * local write into a 500.
 */

function activityId(origin: string, username: string): URL {
  return new URL(
    `${origin}/users/${encodeURIComponent(username)}/activities/${ulid()}`,
  );
}

async function send(
  env: Env,
  origin: string,
  username: string,
  recipients: "followers" | Array<{ id: URL; inboxId: URL | null }>,
  activity: Activity,
): Promise<void> {
  try {
    const { buildFederation } = await import("./federation.ts");
    const federation = await buildFederation(env);
    const ctx = federation.createContext(new URL(origin), env);
    if (recipients === "followers") {
      await ctx.sendActivity({ identifier: username }, "followers", activity);
    } else {
      await ctx.sendActivity({ identifier: username }, recipients, activity);
    }
  } catch (error) {
    console.error("failed to queue activity", {
      type: activity.constructor.name,
      error,
    });
  }
}

/** Nothing to deliver when the account has no accepted followers. */
async function hasFollowers(env: Env, actorId: string): Promise<boolean> {
  const { listFollowerUris } = await import("../db/tables/follows.ts");
  return (await listFollowerUris(env.DB, actorId, 1)).length > 0;
}

export async function sendPostCreate(
  env: Env,
  origin: string,
  user: { username: string },
  post: PostRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!(await hasFollowers(env, actor.id))) return;
  const { postToCreate } = await import("./objects.ts");
  await send(
    env,
    origin,
    user.username,
    "followers",
    postToCreate(post, actor, origin),
  );
}

export async function sendPostUpdate(
  env: Env,
  origin: string,
  user: { username: string },
  post: PostRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!(await hasFollowers(env, actor.id))) return;
  const { Update } = await import("@fedify/vocab");
  const { postToNote } = await import("./objects.ts");
  const update = new Update({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: postToNote(post, actor, origin),
    to: new URL(post.uri),
  });
  await send(env, origin, user.username, "followers", update);
}

export async function sendPostDelete(
  env: Env,
  origin: string,
  user: { username: string },
  post: PostRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!(await hasFollowers(env, actor.id))) return;
  const { Delete } = await import("@fedify/vocab");
  const { postToTombstone } = await import("./objects.ts");
  const del = new Delete({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: postToTombstone(post),
    to: new URL(post.uri),
  });
  await send(env, origin, user.username, "followers", del);
}

export async function sendFollow(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  target: ActorRecord,
): Promise<void> {
  if (target.domain == null || target.uri == null || target.inbox_url == null) {
    return;
  }
  const { Follow } = await import("@fedify/vocab");
  const follow = new Follow({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: new URL(target.uri),
    to: new URL(target.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(target.uri), inboxId: new URL(target.inbox_url) }],
    follow,
  );
}

export async function sendUnfollow(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  target: ActorRecord,
  followUri: string | null,
): Promise<void> {
  if (
    target.domain == null ||
    target.uri == null ||
    target.inbox_url == null ||
    followUri == null
  ) {
    return;
  }
  const { Follow, Undo } = await import("@fedify/vocab");
  const undo = new Undo({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: new Follow({
      id: new URL(followUri),
      actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
      object: new URL(target.uri),
    }),
    to: new URL(target.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(target.uri), inboxId: new URL(target.inbox_url) }],
    undo,
  );
}

export async function sendLike(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  post: PostRecord,
  author: ActorRecord,
  likeUri: string,
): Promise<void> {
  if (author.domain == null || author.uri == null || author.inbox_url == null)
    return;
  const { Like } = await import("@fedify/vocab");
  const like = new Like({
    id: new URL(likeUri),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: new URL(post.uri),
    to: new URL(author.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri), inboxId: new URL(author.inbox_url) }],
    like,
  );
}

export async function sendUndoLike(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  post: PostRecord,
  author: ActorRecord,
  likeUri: string,
): Promise<void> {
  if (author.domain == null || author.uri == null || author.inbox_url == null)
    return;
  const { Like, Undo } = await import("@fedify/vocab");
  const undo = new Undo({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: new Like({
      id: new URL(likeUri),
      actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
      object: new URL(post.uri),
    }),
    to: new URL(author.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri), inboxId: new URL(author.inbox_url) }],
    undo,
  );
}

export async function sendAnnounce(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  post: PostRecord,
  author: ActorRecord,
  announceUri: string,
): Promise<void> {
  if (author.domain == null || author.uri == null || author.inbox_url == null)
    return;
  const { Announce } = await import("@fedify/vocab");
  const announce = new Announce({
    id: new URL(announceUri),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: new URL(post.uri),
    to: new URL(author.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri), inboxId: new URL(author.inbox_url) }],
    announce,
  );
}

export async function sendUndoAnnounce(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  post: PostRecord,
  author: ActorRecord,
  announceUri: string,
): Promise<void> {
  if (author.domain == null || author.uri == null || author.inbox_url == null)
    return;
  const { Announce, Undo } = await import("@fedify/vocab");
  const undo = new Undo({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: new Announce({
      id: new URL(announceUri),
      actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
      object: new URL(post.uri),
    }),
    to: new URL(author.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri), inboxId: new URL(author.inbox_url) }],
    undo,
  );
}
