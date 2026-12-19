import { ulid } from "ulid";
import type { InboxContext } from "@fedify/fedify";
import {
  Accept,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Follow,
  isActor,
  Like,
  Note,
  Question,
  Reject,
  Undo,
  Update,
  type Activity,
  type Actor,
} from "@fedify/vocab";

import { insertActivity } from "../db/tables/activities.ts";
import {
  findActorById,
  findActorByUri,
  type ActorRecord,
} from "../db/tables/actors.ts";
import {
  deleteReaction,
  findReaction,
  setReaction,
} from "../db/tables/emoji-reactions.ts";
import {
  createNotification,
  createNotifications,
} from "../domain/notifications.ts";
import { htmlToText } from "../lib/html.ts";
import { isLocalMention, parseMentions } from "../domain/mentions.ts";
import {
  addAnnounce,
  findAnnounceByUri,
  removeAnnounce,
} from "../db/tables/announces.ts";
import {
  addFavourite,
  findFavouriteByUri,
  removeFavourite,
} from "../db/tables/favourites.ts";
import {
  acceptFollowByUri,
  acceptPendingFollow,
  deleteFollowByUri,
  findFollowBetween,
  findFollowByUri,
  upsertFollow,
} from "../db/tables/follows.ts";
import {
  findPostByUri,
  insertPost,
  softDeletePostByUri,
  updateRemotePost,
  type PostRecord,
} from "../db/tables/posts.ts";
import { deleteNotificationsByPostId } from "../db/tables/notifications.ts";
import {
  findUserById,
  findUserByUsername,
  type UserRecord,
} from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import { ensureLocalActor, ensureRemoteActor } from "../domain/actors.ts";
import { canViewPost, visibilityRank } from "../domain/visibility.ts";
import {
  activityType,
  parseRemoteActor,
  parseRemoteActorEmojis,
  parseRemoteEmojis,
  parseRemoteNote,
} from "./parse.ts";
import { replacePostAttachments } from "../db/tables/post-attachments.ts";
import { upsertRemoteEmojis } from "../db/tables/remote-emojis.ts";

type Inbox = InboxContext<Env>;

async function lookupActor(ctx: Inbox, uri: string): Promise<Actor | null> {
  try {
    const object = await ctx.lookupObject(uri);
    return isActor(object) ? object : null;
  } catch (error) {
    console.warn("failed to fetch remote actor", { uri, error });
    return null;
  }
}

function activityUri(activity: Activity, origin: string): string {
  return activity.id?.href ?? `${origin}/activities/received/${ulid()}`;
}

/** Host comparison for actor/object ownership checks. */
function hostOf(uri: string): string | null {
  try {
    return new URL(uri).host;
  } catch {
    return null;
  }
}

async function record(
  ctx: Inbox,
  activity: Activity,
  status: "processed" | "ignored" = "processed",
): Promise<void> {
  await insertActivity(ctx.data.DB, {
    id: ulid(),
    uri: activityUri(activity, ctx.origin),
    actor_id: null,
    type: activityType(activity),
    object_uri: activity.objectId?.href ?? null,
    target_uri: activity.targetId?.href ?? null,
    direction: "in",
    raw_json: JSON.stringify(await activity.toJsonLd()),
    received_at: new Date().toISOString(),
    status,
    error: null,
  });
}

async function resolveLocalUser(
  ctx: Inbox,
  objectUri: string | null,
): Promise<UserRecord | null> {
  if (ctx.recipient != null) {
    const user = await findUserByUsername(ctx.data.DB, ctx.recipient);
    if (user != null) return user;
  }
  if (objectUri != null) {
    const actor = await findActorByUri(ctx.data.DB, objectUri);
    if (actor?.user_id != null) {
      return await findUserById(ctx.data.DB, actor.user_id);
    }
  }
  return null;
}

export async function handleFollow(ctx: Inbox, follow: Follow): Promise<void> {
  await record(ctx, follow);

  const remoteUri = follow.actorId?.href;
  if (remoteUri == null) return;

  const user = await resolveLocalUser(ctx, follow.objectId?.href ?? null);
  if (user == null) return;

  const now = new Date().toISOString();
  const local = await ensureLocalActor(ctx.data.DB, user, ctx.origin);
  const remoteActor = await lookupActor(ctx, remoteUri);
  const remote = await ensureRemoteActor(
    ctx.data.DB,
    remoteUri,
    now,
    remoteActor != null ? await parseRemoteActor(remoteActor) : undefined,
  );
  if (remote == null) return;
  if (remoteActor != null && remote.domain != null) {
    await upsertRemoteEmojis(
      ctx.data.DB,
      remote.domain,
      await parseRemoteActorEmojis(remoteActor),
      now,
    );
  }

  await upsertFollow(ctx.data.DB, {
    id: ulid(),
    follower_id: remote.id,
    followee_id: local.id,
    state: user.is_locked === 1 ? "pending" : "accepted",
    uri: follow.id?.href ?? null,
    created_at: now,
    accepted_at: user.is_locked === 1 ? null : now,
  });

  if (user.is_locked === 1) {
    await createNotification(ctx.data, {
      id: ulid(),
      userId: user.id,
      actorId: remote.id,
      type: "receiveFollowRequest",
      postId: null,
      createdAt: now,
    });
    return;
  }

  // Auto-accept for this single-operator instance. Delivery is queued by
  // Fedify; its retries are handled by the queue consumer.
  const accept = new Accept({
    id: new URL(`${ctx.origin}/users/${user.username}/activities/${ulid()}`),
    actor: new URL(local.uri!),
    object: follow,
    to: new URL(remote.uri!),
  });
  const inbox = remoteActor?.inboxId ?? null;
  if (inbox == null) {
    console.warn("remote actor has no inbox", { remote: remote.uri });
    return;
  }
  try {
    await ctx.sendActivity(
      { identifier: user.username },
      { id: new URL(remote.uri!), inboxId: inbox },
      accept,
    );
  } catch (error) {
    console.error("failed to send Accept", { remote: remote.uri, error });
  }
}

export async function handleUndo(ctx: Inbox, undo: Undo): Promise<void> {
  await record(ctx, undo);
  const senderUri = undo.actorId?.href;
  const objectUri = undo.objectId?.href;
  if (senderUri == null || objectUri == null) return;

  const sender = await findActorByUri(ctx.data.DB, senderUri);
  if (sender == null) return;

  const follow = await findFollowByUri(ctx.data.DB, objectUri);
  if (follow != null) {
    // Only the follower who created the Follow may undo it.
    if (follow.follower_id !== sender.id) return;
    await deleteFollowByUri(ctx.data.DB, objectUri);
    return;
  }

  // Undo Like / Announce identified by the activity URI.
  const favourite = await findFavouriteByUri(ctx.data.DB, objectUri);
  if (favourite != null && favourite.actor_id === sender.id) {
    await removeFavourite(ctx.data.DB, sender.id, favourite.post_id);
    return;
  }
  const announce = await findAnnounceByUri(ctx.data.DB, objectUri);
  if (announce != null && announce.actor_id === sender.id) {
    await removeAnnounce(ctx.data.DB, sender.id, announce.post_id);
    return;
  }

  // Undo EmojiReact is only trusted when the activity is embedded: reaction
  // rows do not store their activity URI.
  const embedded = await undo.getObject().catch(() => null);
  if (embedded instanceof EmojiReact) {
    const postUri = embedded.objectId?.href;
    if (postUri == null) return;
    const post = await findPostByUri(ctx.data.DB, postUri);
    if (post != null) await deleteReaction(ctx.data.DB, post.id, sender.id);
  }
}

export async function handleAccept(ctx: Inbox, accept: Accept): Promise<void> {
  await record(ctx, accept);
  const senderUri = accept.actorId?.href;
  const objectUri = accept.objectId?.href;
  if (senderUri == null || objectUri == null) return;

  // Only the followee may accept the Follow.
  const sender = await findActorByUri(ctx.data.DB, senderUri);
  if (sender == null) return;
  let follow = await findFollowByUri(ctx.data.DB, objectUri);
  if (follow != null && follow.followee_id !== sender.id) follow = null;

  // Older sends generated a separate activity URI from the stored Follow.
  // The embedded Follow still proves which pending follow the peer accepted.
  if (follow == null) {
    const embedded = await accept.getObject().catch(() => null);
    if (embedded instanceof Follow) {
      const followerUri = embedded.actorId?.href;
      const targetUri = embedded.objectId?.href;
      if (
        followerUri != null &&
        (targetUri == null || targetUri === senderUri)
      ) {
        const follower = await findActorByUri(ctx.data.DB, followerUri);
        if (follower != null && follower.domain == null) {
          const pending = await findFollowBetween(
            ctx.data.DB,
            follower.id,
            sender.id,
          );
          if (pending?.state === "pending") follow = pending;
        }
      }
    }
  }
  if (follow == null) return;

  const now = new Date().toISOString();
  if (follow.uri === objectUri) {
    await acceptFollowByUri(ctx.data.DB, objectUri, now);
  } else {
    await acceptPendingFollow(ctx.data.DB, follow.id, objectUri, now);
  }
}

/** Local notifications for a remote author's reply / mention. */
async function notifyRemoteNote(
  ctx: Inbox,
  post: PostRecord,
  remote: ActorRecord,
  note: {
    contentHtml: string;
    inReplyToUri: string | null;
    quoteUri: string | null;
  },
): Promise<void> {
  const recipients = new Map<string, "reply" | "quote" | "mention">();

  if (note.inReplyToUri != null) {
    const parent = await findPostByUri(ctx.data.DB, note.inReplyToUri);
    if (parent != null) {
      const author = await findActorById(ctx.data.DB, parent.actor_id);
      if (author?.user_id != null) recipients.set(author.user_id, "reply");
    }
  }

  if (note.quoteUri != null) {
    const quoted = await findPostByUri(ctx.data.DB, note.quoteUri);
    if (quoted != null) {
      const author = await findActorById(ctx.data.DB, quoted.actor_id);
      if (author?.user_id != null && !recipients.has(author.user_id)) {
        recipients.set(author.user_id, "quote");
      }
    }
  }

  const localHost = new URL(ctx.origin).host;
  for (const mention of parseMentions(htmlToText(note.contentHtml))) {
    if (!isLocalMention(mention, localHost)) continue;
    const user = await findUserByUsername(ctx.data.DB, mention.username);
    if (user != null && !recipients.has(user.id)) {
      recipients.set(user.id, "mention");
    }
  }

  const now = new Date().toISOString();
  const allowed: Array<{
    id: string;
    userId: string;
    actorId: string;
    type: "reply" | "quote" | "mention";
    postId: string;
    createdAt: string;
  }> = [];
  for (const [userId, type] of recipients) {
    if (!(await canViewPost(ctx.data.DB, post, userId))) continue;
    allowed.push({
      id: ulid(),
      userId,
      actorId: remote.id,
      type,
      postId: post.id,
      createdAt: now,
    });
  }
  if (allowed.length === 0) return;
  await createNotifications(ctx.data, allowed);
}

export async function handleCreate(ctx: Inbox, create: Create): Promise<void> {
  await record(ctx, create);

  const object = await create.getObject();
  if (!(object instanceof Note) && !(object instanceof Question)) return;

  const actorUri = create.actorId?.href;
  const attributionUri = object.attributionId?.href;
  // The sender must be the Note's attribution; otherwise the object is
  // somebody else's and must not be stored under this actor.
  if (
    actorUri != null &&
    attributionUri != null &&
    actorUri !== attributionUri
  ) {
    return;
  }
  const remoteUri = actorUri ?? attributionUri;
  if (remoteUri == null) return;

  const objectUri = object.id?.href;
  if (objectUri == null) return;
  // A remote actor must not create objects under another host. Without this,
  // a sender can target an existing local (or third-party) object URI.
  const actorHost = hostOf(remoteUri);
  const objectHost = hostOf(objectUri);
  if (actorHost == null || objectHost == null || actorHost !== objectHost) {
    return;
  }

  // A Create is insert-only. Edits arrive as Update, and a duplicate delivery
  // must not replace an existing post (security.md S-04).
  if ((await findPostByUri(ctx.data.DB, objectUri)) != null) return;

  const now = new Date().toISOString();
  // Fetch the profile only when this actor is new or was stored without one.
  const existing = await findActorByUri(ctx.data.DB, remoteUri);
  const remoteActor =
    existing == null || existing.inbox_url == null
      ? await lookupActor(ctx, remoteUri)
      : null;
  const remote = await ensureRemoteActor(
    ctx.data.DB,
    remoteUri,
    now,
    remoteActor != null ? await parseRemoteActor(remoteActor) : undefined,
  );
  if (remote == null) return;

  const note = await parseRemoteNote(object, {
    actorUri: remoteUri,
    followersUri: remote.followers_url,
    now,
  });
  if (note == null) return;

  const quoted =
    note.quoteUri == null
      ? null
      : await findPostByUri(ctx.data.DB, note.quoteUri);
  if (quoted != null) {
    // A quote must never widen the target's audience, and the sender must be
    // able to see the target. Otherwise a remote actor could nest a local
    // followers-only/direct (or deleted) post into a public quote.
    if (
      quoted.deleted_at != null ||
      !(await canViewPost(ctx.data.DB, quoted, remote.id)) ||
      visibilityRank(note.visibility) > visibilityRank(quoted.visibility)
    ) {
      return;
    }
  }
  // A remote direct post is readable only by its author and local recipients.
  // Record those recipients explicitly so visibility checks (including
  // notification rendering) agree with who was addressed.
  const visibleActorIds = new Set<string>();
  if (note.visibility === "direct") {
    if (note.inReplyToUri != null) {
      const parent = await findPostByUri(ctx.data.DB, note.inReplyToUri);
      if (parent != null) {
        const author = await findActorById(ctx.data.DB, parent.actor_id);
        if (author?.user_id != null) visibleActorIds.add(author.id);
      }
    }
    if (quoted != null) {
      const author = await findActorById(ctx.data.DB, quoted.actor_id);
      if (author?.user_id != null) visibleActorIds.add(author.id);
    }
    for (const uri of note.mentions) {
      const actor = await findActorByUri(ctx.data.DB, uri);
      if (actor?.user_id != null) visibleActorIds.add(actor.id);
    }
    const localHost = new URL(ctx.origin).host;
    for (const mention of parseMentions(htmlToText(note.contentHtml))) {
      if (!isLocalMention(mention, localHost)) continue;
      const user = await findUserByUsername(ctx.data.DB, mention.username);
      if (user != null) visibleActorIds.add(user.id);
    }
  }

  const post = await insertPost(
    ctx.data.DB,
    {
      id: ulid(),
      actor_id: remote.id,
      uri: note.uri,
      url: note.url,
      type: object instanceof Question ? "Question" : "Note",
      content_html: note.contentHtml,
      content_source: null,
      summary: note.summary,
      sensitive: note.sensitive ? 1 : 0,
      visibility: note.visibility,
      visible_actor_ids: [...visibleActorIds],
      poll: note.poll,
      language: null,
      published_at: note.publishedAt,
      in_reply_to_uri: note.inReplyToUri,
      renote_id: quoted?.id ?? null,
      raw_json: note.rawJson,
      is_local: 0,
      created_at: now,
      updated_at: now,
    },
    { tags: note.tags, mentionActorUris: note.mentions },
  );

  await replacePostAttachments(ctx.data.DB, post.id, note.attachments);
  if (remote.domain != null) {
    await upsertRemoteEmojis(ctx.data.DB, remote.domain, note.emojis, now);
    if (remoteActor != null) {
      const actorEmojis = await parseRemoteActorEmojis(remoteActor);
      await upsertRemoteEmojis(ctx.data.DB, remote.domain, actorEmojis, now);
    }
  }

  try {
    await notifyRemoteNote(ctx, post, remote, note);
  } catch (error) {
    console.error("failed to notify remote note recipients", error);
  }
}

export async function handleDelete(ctx: Inbox, del: Delete): Promise<void> {
  await record(ctx, del);
  const senderUri = del.actorId?.href;
  const objectUri = del.objectId?.href;
  if (senderUri == null || objectUri == null) return;

  // Only the actor that owns the post may delete it.
  const sender = await findActorByUri(ctx.data.DB, senderUri);
  const post = await findPostByUri(ctx.data.DB, objectUri);
  if (sender == null || post == null || post.actor_id !== sender.id) return;

  await softDeletePostByUri(ctx.data.DB, objectUri, new Date().toISOString());
  await deleteNotificationsByPostId(ctx.data.DB, post.id);
}

/** Fallback for activity types that do not have a dedicated listener yet. */
export async function handleOtherActivity(
  ctx: Inbox,
  activity: Activity,
): Promise<void> {
  await record(ctx, activity, "ignored");
}

/** Ensures a remote actor row, fetching the profile on first sight. */
async function remoteActorFor(
  ctx: Inbox,
  uri: string,
): Promise<ActorRecord | null> {
  const existing = await findActorByUri(ctx.data.DB, uri);
  if (existing != null) return existing;
  const actor = await lookupActor(ctx, uri);
  const now = new Date().toISOString();
  const remote = await ensureRemoteActor(
    ctx.data.DB,
    uri,
    now,
    actor != null ? await parseRemoteActor(actor) : undefined,
  );
  if (remote?.domain != null && actor != null) {
    await upsertRemoteEmojis(
      ctx.data.DB,
      remote.domain,
      await parseRemoteActorEmojis(actor),
      now,
    );
  }
  return remote;
}

/** Notifies the local author of a post about a remote interaction. */
async function notifyPostAuthor(
  ctx: Inbox,
  post: PostRecord,
  actor: ActorRecord,
  type: "favourite" | "reblog" | "reaction",
  reaction?: string,
): Promise<void> {
  const author = await findActorById(ctx.data.DB, post.actor_id);
  if (author?.user_id == null) return;
  await createNotification(ctx.data, {
    id: ulid(),
    userId: author.user_id,
    actorId: actor.id,
    type,
    postId: post.id,
    reaction: reaction ?? null,
    createdAt: new Date().toISOString(),
  });
}

export async function handleLike(ctx: Inbox, like: Like): Promise<void> {
  await record(ctx, like);

  const senderUri = like.actorId?.href;
  const objectUri = like.objectId?.href;
  if (senderUri == null || objectUri == null) return;

  const actor = await remoteActorFor(ctx, senderUri);
  if (actor == null) return;
  const post = await findPostByUri(ctx.data.DB, objectUri);
  if (post == null || post.deleted_at != null) return;

  const created = await addFavourite(ctx.data.DB, {
    id: ulid(),
    actorId: actor.id,
    postId: post.id,
    uri: activityUri(like, ctx.origin),
    createdAt: new Date().toISOString(),
  });
  if (created) await notifyPostAuthor(ctx, post, actor, "favourite");
}

export async function handleAnnounce(
  ctx: Inbox,
  announce: Announce,
): Promise<void> {
  await record(ctx, announce);

  const senderUri = announce.actorId?.href;
  const objectUri = announce.objectId?.href;
  if (senderUri == null || objectUri == null) return;

  const actor = await remoteActorFor(ctx, senderUri);
  if (actor == null) return;
  const post = await findPostByUri(ctx.data.DB, objectUri);
  if (post == null || post.deleted_at != null) return;

  const created = await addAnnounce(ctx.data.DB, {
    id: ulid(),
    actorId: actor.id,
    postId: post.id,
    uri: activityUri(announce, ctx.origin),
    createdAt: new Date().toISOString(),
  });
  if (created) await notifyPostAuthor(ctx, post, actor, "reblog");
}

export async function handleEmojiReact(
  ctx: Inbox,
  react: EmojiReact,
): Promise<void> {
  await record(ctx, react);

  const senderUri = react.actorId?.href;
  const objectUri = react.objectId?.href;
  const reaction = react.content?.toString() ?? null;
  if (senderUri == null || objectUri == null || reaction == null) return;

  const actor = await remoteActorFor(ctx, senderUri);
  if (actor == null) return;
  const post = await findPostByUri(ctx.data.DB, objectUri);
  if (post == null || post.deleted_at != null) return;

  const existing = await findReaction(ctx.data.DB, post.id, actor.id);
  await setReaction(ctx.data.DB, {
    id: ulid(),
    postId: post.id,
    actorId: actor.id,
    reaction,
    uri: activityUri(react, ctx.origin),
    createdAt: new Date().toISOString(),
  });
  if (actor.domain != null) {
    await upsertRemoteEmojis(
      ctx.data.DB,
      actor.domain,
      await parseRemoteEmojis(react),
      new Date().toISOString(),
    );
  }
  if (existing?.reaction !== reaction) {
    await notifyPostAuthor(ctx, post, actor, "reaction", reaction);
  }
}

export async function handleUpdate(ctx: Inbox, update: Update): Promise<void> {
  await record(ctx, update);

  const object = await update.getObject();
  if (!(object instanceof Note)) return;

  const senderUri = update.actorId?.href ?? object.attributionId?.href;
  const objectUri = object.id?.href;
  if (senderUri == null || objectUri == null) return;

  const sender = await findActorByUri(ctx.data.DB, senderUri);
  const post = await findPostByUri(ctx.data.DB, objectUri);
  if (sender == null || post == null || post.actor_id !== sender.id) return;

  const now = new Date().toISOString();
  const note = await parseRemoteNote(object, {
    actorUri: senderUri,
    followersUri: sender.followers_url,
    now,
  });
  if (note == null) return;

  await updateRemotePost(ctx.data.DB, objectUri, {
    content_html: note.contentHtml,
    summary: note.summary,
    sensitive: note.sensitive ? 1 : 0,
    updated_at: now,
  });
  await replacePostAttachments(ctx.data.DB, post.id, note.attachments);
  if (sender.domain != null) {
    await upsertRemoteEmojis(ctx.data.DB, sender.domain, note.emojis, now);
  }
}

export async function handleReject(ctx: Inbox, reject: Reject): Promise<void> {
  await record(ctx, reject);

  const senderUri = reject.actorId?.href;
  const objectUri = reject.objectId?.href;
  if (senderUri == null || objectUri == null) return;

  const sender = await findActorByUri(ctx.data.DB, senderUri);
  const follow = await findFollowByUri(ctx.data.DB, objectUri);
  if (sender == null || follow == null || follow.followee_id !== sender.id) {
    return;
  }
  await deleteFollowByUri(ctx.data.DB, objectUri);
}
