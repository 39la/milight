import type { Activity } from "@fedify/vocab";
import { ulid } from "ulid";

import type { ActorRecord } from "../db/tables/actors.ts";
import { findActorsByIds } from "../db/tables/actors.ts";
import { findPostById, type PostRecord } from "../db/tables/posts.ts";
import { canAnnounceToFollowers } from "../domain/visibility.ts";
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
 * `localOnly` posts never leave the instance. Direct posts are delivered, but
 * only to the actors in `visible_actor_ids`; they are never broadcast to
 * followers.
 */
function isBroadcastable(post: PostRecord): boolean {
  return post.local_only === 0;
}

interface DeliveryTarget {
  id: URL;
  inboxId: URL;
}

/** Remote recipients of a `direct` (Misskey `specified`) note. */
async function directTargets(
  env: Env,
  post: PostRecord,
): Promise<DeliveryTarget[]> {
  const actors = await findActorsByIds(env.DB, post.visible_actor_ids);
  return actors.flatMap((actor) =>
    actor.domain == null || actor.uri == null || actor.inbox_url == null
      ? []
      : [{ id: new URL(actor.uri), inboxId: new URL(actor.inbox_url) }],
  );
}

function directAudience(targets: DeliveryTarget[]): { to: URL } {
  return { to: targets[0]!.id };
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
  if (!isBroadcastable(post) || !canAnnounceToFollowers(post, actor.id)) {
    return;
  }
  const targets =
    post.visibility === "direct" ? await directTargets(env, post) : null;
  if (targets != null && targets.length === 0) return;
  if (targets == null && !(await hasRemoteFollowers(env, actor.id))) return;
  const { postToCreate } = await import("./objects.ts");
  const { buildNoteTags } = await import("./tags.ts");
  const { buildNoteAttachments } = await import("./attachments.ts");
  const [tags, attachments, quoteUri] = await Promise.all([
    buildNoteTags(env, post, origin),
    buildNoteAttachments(env.DB, post.id, origin),
    quoteUriFor(env, post),
  ]);
  if (targets != null) {
    for (const target of targets) {
      await send(
        env,
        origin,
        user.username,
        [target],
        postToCreate(
          post,
          actor,
          origin,
          tags,
          attachments,
          quoteUri,
          directAudience([target]),
        ),
      );
    }
    return;
  }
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
  if (!isBroadcastable(post) || !canAnnounceToFollowers(post, actor.id)) {
    return;
  }
  const targets =
    post.visibility === "direct" ? await directTargets(env, post) : null;
  if (targets != null && targets.length === 0) return;
  if (targets == null && !(await hasRemoteFollowers(env, actor.id))) return;
  const { Update } = await import("@fedify/vocab");
  const { postToObject } = await import("./objects.ts");
  const { buildNoteTags } = await import("./tags.ts");
  const { buildNoteAttachments } = await import("./attachments.ts");
  const [tags, attachments, quoteUri] = await Promise.all([
    buildNoteTags(env, post, origin),
    buildNoteAttachments(env.DB, post.id, origin),
    quoteUriFor(env, post),
  ]);
  const updateFor = (audience?: { to: URL }) =>
    new Update({
      id: activityId(origin, user.username),
      actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
      object: postToObject(
        post,
        actor,
        origin,
        tags,
        attachments,
        quoteUri,
        audience,
      ),
      to: audience?.to ?? new URL(post.uri),
    });
  if (targets != null) {
    for (const target of targets) {
      await send(
        env,
        origin,
        user.username,
        [target],
        updateFor(directAudience([target])),
      );
    }
    return;
  }
  await send(env, origin, user.username, "followers", updateFor());
}

export async function sendPostDelete(
  env: Env,
  origin: string,
  user: { username: string },
  post: PostRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!isBroadcastable(post)) return;
  const targets =
    post.visibility === "direct" ? await directTargets(env, post) : null;
  if (targets != null && targets.length === 0) return;
  if (targets == null && !(await hasRemoteFollowers(env, actor.id))) return;
  const { Delete } = await import("@fedify/vocab");
  const { postToTombstone } = await import("./objects.ts");
  const deleteFor = (audience?: { to: URL }) =>
    new Delete({
      id: activityId(origin, user.username),
      actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
      object: postToTombstone(post),
      to: audience?.to ?? new URL(post.uri),
    });
  if (targets != null) {
    for (const target of targets) {
      await send(
        env,
        origin,
        user.username,
        [target],
        deleteFor(directAudience([target])),
      );
    }
    return;
  }
  await send(env, origin, user.username, "followers", deleteFor());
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
  followUri: string,
): Promise<void> {
  if (
    target.domain == null ||
    target.uri == null ||
    target.inbox_url == null ||
    followUri === ""
  ) {
    return;
  }
  const { Follow } = await import("@fedify/vocab");
  const follow = new Follow({
    // The stored follow row uses this URI. Reuse it so Accept{Follow} and
    // Undo{Follow} can be matched by URI.
    id: new URL(followUri),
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

/** Sends `Accept{Follow}` to a remote follower. */
export async function sendAccept(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  follower: ActorRecord,
  followUri: string | null,
): Promise<void> {
  if (
    follower.domain == null ||
    follower.uri == null ||
    follower.inbox_url == null ||
    actor.uri == null ||
    followUri == null
  ) {
    return;
  }
  const { Accept, Follow } = await import("@fedify/vocab");
  const follow = new Follow({
    id: new URL(followUri),
    actor: new URL(follower.uri),
    object: new URL(actor.uri),
  });
  const accept = new Accept({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri),
    object: follow,
    to: new URL(follower.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(follower.uri), inboxId: new URL(follower.inbox_url) }],
    accept,
  );
}

/** Sends `Reject{Follow}` to a remote follower. */
export async function sendReject(
  env: Env,
  origin: string,
  user: { username: string },
  actor: ActorRecord,
  follower: ActorRecord,
  followUri: string | null,
): Promise<void> {
  if (
    follower.domain == null ||
    follower.uri == null ||
    follower.inbox_url == null ||
    actor.uri == null ||
    followUri == null
  ) {
    return;
  }
  const { Follow, Reject } = await import("@fedify/vocab");
  const follow = new Follow({
    id: new URL(followUri),
    actor: new URL(follower.uri),
    object: new URL(actor.uri),
  });
  const reject = new Reject({
    id: activityId(origin, user.username),
    actor: new URL(actor.uri),
    object: follow,
    to: new URL(follower.uri),
  });
  await send(
    env,
    origin,
    user.username,
    [{ id: new URL(follower.uri), inboxId: new URL(follower.inbox_url) }],
    reject,
  );
}
