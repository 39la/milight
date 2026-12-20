import type { Activity } from "@fedify/vocab";
import { ulid } from "ulid";

import type { ActorRecord } from "../db/tables/actors.ts";
import {
  findActorById,
  findActorsByIds,
  findActorByUri,
} from "../db/tables/actors.ts";
import { findFileById } from "../db/tables/files.ts";
import { findFollowBetween } from "../db/tables/follows.ts";
import { findPostById, type PostRecord } from "../db/tables/posts.ts";
import type { UserRecord } from "../db/tables/users.ts";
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
    const { buildOutboundFederation } =
      await import("./federation-outbound.ts");
    const federation = await buildOutboundFederation(env);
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

interface AddressedTarget {
  actorId: string;
  target: DeliveryTarget;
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

function remoteTarget(actor: ActorRecord): DeliveryTarget | null {
  if (actor.domain == null || actor.uri == null || actor.inbox_url == null) {
    return null;
  }
  return { id: new URL(actor.uri), inboxId: new URL(actor.inbox_url) };
}

/**
 * Remote actors that must receive a non-direct note in addition to followers:
 * mentioned accounts, the author of the post being replied to, and the author
 * of a quoted post. This mirrors Misskey's direct delivery recipes so a
 * non-follower mention/reply still reaches the addressed inbox.
 */
async function deliveryExtras(
  env: Env,
  post: PostRecord,
  tags: readonly { kind: string; href: string }[],
): Promise<AddressedTarget[]> {
  const actors = new Map<string, ActorRecord>();
  const add = (actor: ActorRecord | null) => {
    if (actor != null) actors.set(actor.id, actor);
  };
  for (const tag of tags) {
    if (tag.kind === "mention") {
      add(await findActorByUri(env.DB, tag.href));
    }
  }
  for (const postId of [post.in_reply_to_id, post.renote_id]) {
    if (postId == null) continue;
    const linked = await findPostById(env.DB, postId);
    if (linked != null) add(await findActorById(env.DB, linked.actor_id));
  }
  return [...actors.values()].flatMap((actor) => {
    const target = remoteTarget(actor);
    return target == null ? [] : [{ actorId: actor.id, target }];
  });
}

/**
 * Delivers one non-direct activity to remote followers and any addressed
 * remote actors. An addressed actor that already follows the author is
 * skipped because the followers delivery already reaches their inbox.
 */
async function deliverToFollowersAndExtras(
  env: Env,
  origin: string,
  username: string,
  actor: ActorRecord,
  extras: readonly AddressedTarget[],
  activity: Activity,
): Promise<void> {
  const toFollowers = await hasRemoteFollowers(env, actor.id);
  if (!toFollowers && extras.length === 0) return;
  if (toFollowers) {
    await send(env, origin, username, "followers", activity);
  }
  const directTargets: DeliveryTarget[] = [];
  for (const extra of extras) {
    if (toFollowers) {
      const follow = await findFollowBetween(env.DB, extra.actorId, actor.id);
      if (follow?.state === "accepted") continue;
    }
    directTargets.push(extra.target);
  }
  if (directTargets.length > 0) {
    await send(env, origin, username, directTargets, activity);
  }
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
  const direct =
    post.visibility === "direct" ? await directTargets(env, post) : null;
  if (direct != null && direct.length === 0) return;
  if (direct == null && !canAnnounceToFollowers(post, actor.id)) return;
  const { buildNoteTags } = await import("./tags.ts");
  const tags = await buildNoteTags(env, post, origin);
  let extras: AddressedTarget[] = [];
  if (direct == null) {
    extras = await deliveryExtras(env, post, tags);
    if (extras.length === 0 && !(await hasRemoteFollowers(env, actor.id))) {
      // Keep the common local-only path free of the federation bundle: the
      // Vitest Worker terminates if @fedify/vocab is loaded there.
      return;
    }
  }
  const { buildNoteAttachments } = await import("./attachments.ts");
  const [attachments, quoteUri] = await Promise.all([
    buildNoteAttachments(env.DB, post.id, origin),
    quoteUriFor(env, post),
  ]);
  const { postToCreate } = await import("./objects.ts");
  if (direct != null) {
    for (const target of direct) {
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
  const activity = postToCreate(
    post,
    actor,
    origin,
    tags,
    attachments,
    quoteUri,
  );
  await deliverToFollowersAndExtras(
    env,
    origin,
    user.username,
    actor,
    extras,
    activity,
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
  const preDirect =
    post.visibility === "direct" ? await directTargets(env, post) : null;
  if (preDirect != null && preDirect.length === 0) return;
  if (preDirect == null && !canAnnounceToFollowers(post, actor.id)) return;
  const { buildNoteTags } = await import("./tags.ts");
  const tags = await buildNoteTags(env, post, origin);
  const extras = preDirect == null ? await deliveryExtras(env, post, tags) : [];
  if (
    preDirect == null &&
    extras.length === 0 &&
    !(await hasRemoteFollowers(env, actor.id))
  ) {
    return;
  }
  const { Update } = await import("@fedify/vocab");
  const { postToObject } = await import("./objects.ts");
  const { buildNoteAttachments } = await import("./attachments.ts");
  const [attachments, quoteUri] = await Promise.all([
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
  if (preDirect != null) {
    for (const target of preDirect) {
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
  await deliverToFollowersAndExtras(
    env,
    origin,
    user.username,
    actor,
    extras,
    updateFor(),
  );
}

export async function sendPostDelete(
  env: Env,
  origin: string,
  user: { username: string },
  post: PostRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!isBroadcastable(post)) return;
  const preDirect =
    post.visibility === "direct" ? await directTargets(env, post) : null;
  if (preDirect != null && preDirect.length === 0) return;
  let extras: AddressedTarget[] = [];
  if (preDirect == null) {
    const { buildNoteTags } = await import("./tags.ts");
    const tags = await buildNoteTags(env, post, origin);
    extras = await deliveryExtras(env, post, tags);
    if (extras.length === 0 && !(await hasRemoteFollowers(env, actor.id))) {
      return;
    }
  }
  const { Delete } = await import("@fedify/vocab");
  const { postToTombstone } = await import("./objects.ts");
  const deleteFor = (audience?: { to: URL }) =>
    new Delete({
      id: activityId(origin, user.username),
      actor: new URL(actor.uri ?? `${origin}/users/${user.username}`),
      object: postToTombstone(post),
      to: audience?.to ?? new URL(post.uri),
    });
  if (preDirect != null) {
    for (const target of preDirect) {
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
  await deliverToFollowersAndExtras(
    env,
    origin,
    user.username,
    actor,
    extras,
    deleteFor(),
  );
}

/**
 * Sends `Update(Person)` to remote followers after a local profile change.
 *
 * The Actor document itself is served live from `users`; this activity lets
 * peers refresh their cached copy (display name, bio, avatar/banner, fields,
 * locked/discoverable flags) without waiting for a manual refetch.
 */
export async function sendActorUpdate(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
): Promise<void> {
  if (!(await hasRemoteFollowers(env, actor.id))) return;
  const {
    Endpoints,
    Image,
    Person,
    PropertyValue,
    PUBLIC_COLLECTION,
    Service,
    Update,
  } = await import("@fedify/vocab");
  const [avatar, banner, aliases] = await Promise.all([
    user.avatar_file_id == null
      ? null
      : findFileById(env.DB, user.avatar_file_id),
    user.banner_file_id == null
      ? null
      : findFileById(env.DB, user.banner_file_id),
    findActorsByIds(env.DB, user.also_known_as),
  ]);
  const actorUri =
    actor.uri ?? `${origin}/users/${encodeURIComponent(user.username)}`;
  const ActorClass = user.is_bot === 1 ? Service : Person;
  const person = new ActorClass({
    id: new URL(actorUri),
    preferredUsername: user.username,
    name: user.display_name || user.username,
    summary: user.bio || null,
    url: new URL(`${origin}/@${encodeURIComponent(user.username)}`),
    inbox: new URL(actor.inbox_url ?? `${actorUri}/inbox`),
    outbox: new URL(actor.outbox_url ?? `${actorUri}/outbox`),
    followers: new URL(actor.followers_url ?? `${actorUri}/followers`),
    following: new URL(actor.following_url ?? `${actorUri}/following`),
    endpoints: new Endpoints({ sharedInbox: new URL(`${origin}/inbox`) }),
    icon: avatar == null ? null : new Image({ url: new URL(avatar.url) }),
    image: banner == null ? null : new Image({ url: new URL(banner.url) }),
    attachments: user.fields.map(
      (field) => new PropertyValue({ name: field.name, value: field.value }),
    ),
    aliases: aliases.flatMap((alias) =>
      alias.uri == null ? [] : [new URL(alias.uri)],
    ),
    manuallyApprovesFollowers: user.is_locked === 1,
    discoverable: user.is_explorable === 1,
  });
  const update = new Update({
    id: activityId(origin, user.username),
    actor: new URL(actorUri),
    object: person,
    to: PUBLIC_COLLECTION,
  });
  await send(env, origin, user.username, "followers", update);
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
