import { createFederationBuilder, type Federation } from "@fedify/fedify";
import { WorkersD1KvStore, WorkersMessageQueue } from "@fedify/cfworkers";
import {
  Accept,
  Activity,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Endpoints,
  Follow,
  Like,
  Note,
  Person,
  Reject,
  Undo,
  Update,
  type Recipient,
} from "@fedify/vocab";

import {
  findActorById,
  findLocalActorByUsername,
} from "../db/tables/actors.ts";
import { listFollowerUris, listFollowingUris } from "../db/tables/follows.ts";
import { findActorKeys } from "../db/tables/keys.ts";
import {
  countLocalPosts,
  findPostById,
  listPostsByActor,
} from "../db/tables/posts.ts";
import { countUsers, findUserByUsername } from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import { resolveOrigin } from "../lib/origin.ts";
import {
  handleAccept,
  handleAnnounce,
  handleCreate,
  handleDelete,
  handleEmojiReact,
  handleFollow,
  handleLike,
  handleOtherActivity,
  handleReject,
  handleUndo,
  handleUpdate,
} from "./inbox.ts";
import { loadActorKeyPairs } from "./keys.ts";
import { postToCreate, postToNote, postToTombstone } from "./objects.ts";

const builder = createFederationBuilder<Env>();

/**
 * Fedify's followers/following dispatchers expect recipients rather than bare
 * URLs. `inboxId` is irrelevant here: the dispatcher only serializes `id` into
 * the collection, and only `sendActivity` uses the inbox.
 */
function uriRecipient(uri: string): Recipient {
  return { id: new URL(uri), inboxId: null };
}

builder
  .setActorDispatcher("/users/{identifier}", async (ctx, identifier) => {
    const user = await findUserByUsername(ctx.data.DB, identifier);
    if (user == null) return null;

    const keys = await ctx.getActorKeyPairs(identifier);
    return new Person({
      id: ctx.getActorUri(identifier),
      preferredUsername: user.username,
      name: user.display_name || user.username,
      summary: user.bio || null,
      url: new URL(`/@${user.username}`, ctx.origin),
      inbox: ctx.getInboxUri(identifier),
      outbox: ctx.getOutboxUri(identifier),
      followers: ctx.getFollowersUri(identifier),
      following: ctx.getFollowingUri(identifier),
      endpoints: new Endpoints({ sharedInbox: ctx.getInboxUri() }),
      publicKey: keys[0]?.cryptographicKey ?? null,
      assertionMethods: keys.map((key) => key.multikey),
      manuallyApprovesFollowers: false,
      discoverable: true,
    });
  })
  .setKeyPairsDispatcher(async (ctx, identifier) => {
    const user = await findUserByUsername(ctx.data.DB, identifier);
    if (user == null) return [];
    const kek = ctx.data.USER_KEK;
    if (!kek) throw new Error("USER_KEK is not configured");
    const rows = await findActorKeys(ctx.data.DB, user.id);
    return await loadActorKeyPairs(rows, kek);
  });

builder.setOutboxDispatcher(
  "/users/{identifier}/outbox",
  async (ctx, identifier, cursor) => {
    const actor = await findLocalActorByUsername(ctx.data.DB, identifier);
    if (actor == null) return { items: [] };

    const limit = 20;
    const posts = await listPostsByActor(ctx.data.DB, actor.id, {
      limit,
      maxId: cursor ?? undefined,
      visibilities: ["public", "unlisted"],
    });
    const items = posts.map((post) => postToCreate(post, actor, ctx.origin));
    return {
      items,
      nextCursor: posts.length === limit ? posts[posts.length - 1]?.id : null,
    };
  },
);

builder.setFollowersDispatcher(
  "/users/{identifier}/followers",
  async (ctx, identifier) => {
    const actor = await findLocalActorByUsername(ctx.data.DB, identifier);
    if (actor == null) return { items: [] };
    const followers = await listFollowerUris(ctx.data.DB, actor.id);
    return { items: followers.map(uriRecipient) };
  },
);

builder.setFollowingDispatcher(
  "/users/{identifier}/following",
  async (ctx, identifier) => {
    const actor = await findLocalActorByUsername(ctx.data.DB, identifier);
    if (actor == null) return { items: [] };
    const following = await listFollowingUris(ctx.data.DB, actor.id);
    return { items: following.map((uri) => new URL(uri)) };
  },
);

builder.setObjectDispatcher(
  Note,
  "/users/{identifier}/statuses/{id}",
  async (ctx, values) => {
    const post = await findPostById(ctx.data.DB, values.id);
    if (post == null) return null;

    const actor = await findActorById(ctx.data.DB, post.actor_id);
    if (actor == null) return null;
    if (actor.preferred_username !== values.identifier) return null;

    if (post.deleted_at != null) return postToTombstone(post);
    return postToNote(post, actor, ctx.origin);
  },
);

builder.setNodeInfoDispatcher("/nodeinfo/2.1", async (ctx) => {
  const total = await countUsers(ctx.data.DB);
  const localPosts = await countLocalPosts(ctx.data.DB);
  return {
    software: {
      name: "fedifaas",
      version: ctx.data.SOFTWARE_VERSION ?? "0.1.0",
    },
    protocols: ["activitypub"],
    services: { inbound: [], outbound: [] },
    openRegistrations: ctx.data.OPEN_REGISTRATIONS === "true",
    usage: { users: { total }, localPosts, localComments: 0 },
    metadata: {
      nodeName: ctx.data.INSTANCE_NAME ?? "FediFaaS",
    },
  };
});

builder
  .setInboxListeners("/users/{identifier}/inbox", "/inbox")
  .on(Follow, handleFollow)
  .on(Accept, handleAccept)
  .on(Undo, handleUndo)
  .on(Create, handleCreate)
  .on(Delete, handleDelete)
  .on(Like, handleLike)
  .on(Announce, handleAnnounce)
  .on(EmojiReact, handleEmojiReact)
  .on(Update, handleUpdate)
  .on(Reject, handleReject)
  .on(Activity, handleOtherActivity)
  .onError((_ctx, error) => {
    console.error("inbox listener failed", error);
  });

export async function buildFederation(
  env: Env,
  request?: Request,
): Promise<Federation<Env>> {
  return await builder.build({
    kv: new WorkersD1KvStore(env.DB, { initialized: true }),
    queue: new WorkersMessageQueue(env.QUEUE),
    manuallyStartQueue: true,
    origin: resolveOrigin(env, request),
    userAgent: `FediFaaS/${env.SOFTWARE_VERSION ?? "0.1.0"}`,
  });
}
