import type { Activity } from "@fedify/vocab";
import { ulid } from "ulid";

import type { ActorRecord } from "../db/tables/actors.ts";
import { findPostById, type PostRecord } from "../db/tables/posts.ts";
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

/** Nothing to deliver when the account has no accepted remote followers. */
async function hasRemoteFollowers(env: Env, actorId: string): Promise<boolean> {
  const follows = await import("../db/tables/follows.ts");
  return await follows.hasRemoteFollowers(env.DB, actorId);
}

/**
 * Direct posts have no recipient model yet. Broadcasting them to followers
 * leaks the content (`docs/design/security.md` S-02), so keep them local
 * until mentions / specified recipients are stored.
 *
 * TODO: replace with a real audience once mentions are modelled.
 */
function isBroadcastable(post: PostRecord): boolean {
  return post.visibility !== "direct";
}

/** URI of the quoted post, when this Note is a quote. */
async function quoteUriFor(env: Env, post: PostRecord): Promise<string | null> {
  if (post.renote_id == null) return null;
  return (await findPostById(env.DB, post.renote_id))?.uri ?? null;
}

export async function sendPostCreate(
  env: Env,
  origin: string,
  user: { username: string },
  post: PostRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!isBroadcastable(post)) return;
  if (!(await hasRemoteFollowers(env, actor.id))) return;
  const { postToCreate } = await import("./objects.ts");
  const { buildNoteTags } = await import("./tags.ts");
  const { buildNoteAttachments } = await import("./attachments.ts");
  const [tags, attachments, quoteUri] = await Promise.all([
    buildNoteTags(env, post, origin),
    buildNoteAttachments(env.DB, post.id, origin),
    quoteUriFor(env, post),
  ]);
  await send(
    env,
    origin,
    user.username,
    "followers",
    postToCreate(post, actor, origin, tags, attachments, quoteUri),
  );
}

export async function sendPostUpdate(
  env: Env,
  origin: string,
  user: { username: string },
  post: PostRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!isBroadcastable(post)) return;
  if (!(await hasRemoteFollowers(env, actor.id))) return;
  const { Update } = await import("@fedify/vocab");
  const { postToNote } = await import("./objects.ts");
  const { buildNoteTags } = await import("./tags.ts");
  const { buildNoteAttachments } = await import("./attachments.ts");
  const [tags, attachments, quoteUri] = await Promise.all([
    buildNoteTags(env, post, origin),
    buildNoteAttachments(env.DB, post.id, origin),
    quoteUriFor(env, post),
  ]);
  const update = new Update({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: postToNote(post, actor, origin, tags, attachments, quoteUri),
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
  if (!isBroadcastable(post)) return;
  if (!(await hasRemoteFollowers(env, actor.id))) return;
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

export async function sendEmojiReact(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  post: PostRecord,
  author: ActorRecord,
  reactUri: string,
  reaction: string,
): Promise<void> {
  if (author.domain == null || author.uri == null || author.inbox_url == null) {
    return;
  }
  const { emojiReactActivity } = await import("./objects.ts");
  const react = emojiReactActivity(
    actor,
    post,
    reaction,
    reactUri,
    origin,
    new URL(author.uri),
  );
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri), inboxId: new URL(author.inbox_url) }],
    react,
  );
}

export async function sendUndoEmojiReact(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  post: PostRecord,
  author: ActorRecord,
  reactUri: string,
  reaction: string,
): Promise<void> {
  if (author.domain == null || author.uri == null || author.inbox_url == null) {
    return;
  }
  const { undoEmojiReactActivity } = await import("./objects.ts");
  const undo = undoEmojiReactActivity(
    actor,
    post,
    reaction,
    reactUri,
    activityId(origin, user.username).href,
    origin,
    new URL(author.uri),
  );
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri), inboxId: new URL(author.inbox_url) }],
    undo,
  );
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
  if (!isBroadcastable(post)) return;

  // Resolve delivery targets before loading @fedify/vocab: a fully local
  // renote must not pay for the federation bundle.
  const toFollowers = await hasRemoteFollowers(env, actor.id);
  const toAuthor =
    author.domain != null && author.uri != null && author.inbox_url != null;
  if (!toFollowers && !toAuthor) return;

  const { postToAnnounce } = await import("./objects.ts");
  const announce = postToAnnounce(post, actor, origin, announceUri);

  // Followers are the primary audience of an Announce; the author receives a
  // copy so their instance can surface the reblog notification.
  if (toFollowers) {
    await send(env, origin, user.username, "followers", announce);
  }
  if (!toAuthor) return;
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri!), inboxId: new URL(author.inbox_url!) }],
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
  if (!isBroadcastable(post)) return;

  const toFollowers = await hasRemoteFollowers(env, actor.id);
  const toAuthor =
    author.domain != null && author.uri != null && author.inbox_url != null;
  if (!toFollowers && !toAuthor) return;

  const { Undo } = await import("@fedify/vocab");
  const { postAudience, postToAnnounce } = await import("./objects.ts");
  const audience = postAudience(post, actor, origin);
  const undo = new Undo({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
    object: postToAnnounce(post, actor, origin, announceUri),
    to: audience.to,
    cc: audience.cc ?? null,
  });

  if (toFollowers) {
    await send(env, origin, user.username, "followers", undo);
  }
  if (!toAuthor) return;
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(author.uri!), inboxId: new URL(author.inbox_url!) }],
    undo,
  );
}
