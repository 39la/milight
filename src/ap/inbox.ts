import { ulid } from "ulid";
import type { InboxContext } from "@fedify/fedify";
import {
  Accept,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Follow,
  getRawPropertyValue,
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
  findReactionByUri,
  setReaction,
} from "../db/tables/emoji-reactions.ts";
import {
  createNotification,
  createNotifications,
} from "../domain/notifications.ts";
import { htmlToText } from "../lib/html.ts";
import { isLocalMention, parseMentions } from "../domain/mentions.ts";
import { canonicalInboundReaction } from "../domain/reactions.ts";
import {
  addAnnounce,
  findAnnounceByUri,
  removeAnnounce,
} from "../db/tables/announces.ts";
import {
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
import { isResolvableIdentifier, resolveRemote } from "./resolve.ts";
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

/**
 * Returns a stored post for `uri`, fetching and persisting the remote Note on
 * demand. Inbound Announce, replies, quotes, and reactions can reference a
 * remote object this instance has not cached yet; dropping those references
 * loses the boost/quote/reply relation or the reaction entirely.
 */
async function resolveInboundPost(
  ctx: Inbox,
  uri: string,
): Promise<PostRecord | null> {
  const existing = await findPostByUri(ctx.data.DB, uri);
  if (existing != null) return existing;
  if (!isResolvableIdentifier(uri)) return null;
  try {
    const resolved = await resolveRemote(ctx.data, ctx.origin, uri, {
      lookup: async (identifier) => {
        try {
          return await ctx.lookupObject(identifier);
        } catch (error) {
          console.warn("failed to fetch referenced remote object", {
            identifier,
            error,
          });
          return null;
        }
      },
    });
    return resolved?.type === "note" ? resolved.post : null;
  } catch (error) {
    console.warn("failed to resolve referenced remote post", { uri, error });
    return null;
  }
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

  await createNotification(ctx.data, {
    id: ulid(),
    userId: user.id,
    actorId: remote.id,
    type: "follow",
    postId: null,
    createdAt: now,
  });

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
  const reaction = await findReactionByUri(ctx.data.DB, objectUri);
  if (reaction != null && reaction.actor_id === sender.id) {
    await deleteReaction(ctx.data.DB, reaction.post_id, sender.id);
    return;
  }
  const announce = await findAnnounceByUri(ctx.data.DB, objectUri);
  if (announce != null && announce.actor_id === sender.id) {
    await removeAnnounce(ctx.data.DB, sender.id, announce.post_id);
    return;
  }

  // Older rows may not have a URI. An embedded Like is always a reaction
  // (Misskey maps every inbound Like to a reaction, using ❤ as the fallback).
  const embedded = await undo.getObject().catch(() => null);
  if (embedded instanceof EmojiReact || embedded instanceof Like) {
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
  const accepted =
    follow.uri === objectUri
      ? await acceptFollowByUri(ctx.data.DB, objectUri, now)
      : await acceptPendingFollow(ctx.data.DB, follow.id, objectUri, now);
  if (!accepted) return;

  // The local follower who sent this Follow gets the Misskey
  // `followRequestAccepted` notification (not the remote followee).
  const followerActor = await findActorById(ctx.data.DB, follow.follower_id);
  if (followerActor?.user_id == null) return;
  await createNotification(ctx.data, {
    id: ulid(),
    userId: followerActor.user_id,
    actorId: sender.id,
    type: "followRequestAccepted",
    postId: null,
    createdAt: now,
  });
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

  const [quoted, replyParent] = await Promise.all([
    note.quoteUri == null
      ? Promise.resolve(null)
      : resolveInboundPost(ctx, note.quoteUri),
    note.inReplyToUri == null
      ? Promise.resolve(null)
      : resolveInboundPost(ctx, note.inReplyToUri),
  ]);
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
    if (replyParent != null) {
      const author = await findActorById(ctx.data.DB, replyParent.actor_id);
      if (author?.user_id != null) visibleActorIds.add(author.id);
    }
    if (quoted != null) {
      const author = await findActorById(ctx.data.DB, quoted.actor_id);
      if (author?.user_id != null) visibleActorIds.add(author.id);
    }
    // A direct Note addresses local recipients in `to` / `cc`; those audience
    // URIs are authoritative even when the peer omits a Mention tag.
    for (const uri of note.audienceUris) {
      const actor = await findActorByUri(ctx.data.DB, uri);
      if (actor?.user_id != null) visibleActorIds.add(actor.id);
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
      in_reply_to_id: replyParent?.id ?? null,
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

/**
 * Stores or replaces the actor's reaction to a post and notifies its author.
 * Used for both FEP-0444 EmojiReact and Misskey's Like-with-reaction form.
 */
async function applyInboundReaction(
  ctx: Inbox,
  post: PostRecord,
  actor: ActorRecord,
  reaction: string,
  uri: string,
  source: Parameters<typeof parseRemoteEmojis>[0],
): Promise<void> {
  const existing = await findReaction(ctx.data.DB, post.id, actor.id);
  const now = new Date().toISOString();
  const canonical = canonicalInboundReaction(reaction, actor.domain);
  await setReaction(ctx.data.DB, {
    id: ulid(),
    postId: post.id,
    actorId: actor.id,
    reaction: canonical,
    uri,
    createdAt: now,
  });
  if (actor.domain != null) {
    await upsertRemoteEmojis(
      ctx.data.DB,
      actor.domain,
      await parseRemoteEmojis(source),
      now,
    );
  }
  if (existing?.reaction !== canonical) {
    await notifyPostAuthor(ctx, post, actor, "reaction", canonical);
  }
}

const MISSKEY_REACTION_IRI = "https://misskey-hub.net/ns#_misskey_reaction";

/**
 * Mirrors upstream Misskey's `reactionService.create(actor, note,
 * activity._misskey_reaction ?? activity.content ?? activity.name)`:
 * every inbound Like is a reaction, and ❤ is used when none is present.
 */
async function reactionFromLike(like: Like): Promise<string> {
  let raw: unknown = null;
  try {
    raw = await getRawPropertyValue(like, MISSKEY_REACTION_IRI);
  } catch {
    raw = null;
  }
  const rawValue =
    typeof raw === "string"
      ? raw
      : raw != null &&
          typeof raw === "object" &&
          "@value" in raw &&
          typeof (raw as { "@value": unknown })["@value"] === "string"
        ? (raw as { "@value": string })["@value"]
        : "";
  return (
    rawValue || like.content?.toString() || like.name?.toString() || "\u2764"
  );
}

export async function handleLike(ctx: Inbox, like: Like): Promise<void> {
  await record(ctx, like);

  const senderUri = like.actorId?.href;
  const objectUri = like.objectId?.href;
  if (senderUri == null || objectUri == null) return;

  const actor = await remoteActorFor(ctx, senderUri);
  if (actor == null) return;
  const post = await resolveInboundPost(ctx, objectUri);
  if (post == null || post.deleted_at != null) return;

  // Upstream Misskey never turns a Like into a favourite: Misskey favourites
  // are local-only and do not federate. Plain Likes from other software are
  // stored as the fallback ❤ reaction.
  const reaction = await reactionFromLike(like);
  await applyInboundReaction(
    ctx,
    post,
    actor,
    reaction,
    activityUri(like, ctx.origin),
    like,
  );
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
  const post = await resolveInboundPost(ctx, objectUri);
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
  const reaction = react.content?.toString() ?? "";
  if (senderUri == null || objectUri == null || reaction === "") return;

  const actor = await remoteActorFor(ctx, senderUri);
  if (actor == null) return;
  const post = await resolveInboundPost(ctx, objectUri);
  if (post == null || post.deleted_at != null) return;

  await applyInboundReaction(
    ctx,
    post,
    actor,
    reaction,
    activityUri(react, ctx.origin),
    react,
  );
}

export async function handleUpdate(ctx: Inbox, update: Update): Promise<void> {
  await record(ctx, update);

  const object = await update.getObject().catch(() => null);
  if (object == null) return;

  const now = new Date().toISOString();
  if (isActor(object)) {
    const senderUri = update.actorId?.href;
    const objectUri = object.id?.href;
    if (senderUri == null || objectUri == null || senderUri !== objectUri) {
      return;
    }
    const existing = await findActorByUri(ctx.data.DB, senderUri);
    // Never let an Update overwrite a local actor (or create a local row).
    if (existing != null && existing.domain == null) return;
    const updated = await ensureRemoteActor(
      ctx.data.DB,
      senderUri,
      now,
      await parseRemoteActor(object),
    );
    if (updated?.domain != null) {
      await upsertRemoteEmojis(
        ctx.data.DB,
        updated.domain,
        await parseRemoteActorEmojis(object),
        now,
      );
    }
    return;
  }

  if (!(object instanceof Note)) return;

  const senderUri = update.actorId?.href ?? object.attributionId?.href;
  const objectUri = object.id?.href;
  if (senderUri == null || objectUri == null) return;

  const sender = await findActorByUri(ctx.data.DB, senderUri);
  const post = await findPostByUri(ctx.data.DB, objectUri);
  if (sender == null || post == null || post.actor_id !== sender.id) return;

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
