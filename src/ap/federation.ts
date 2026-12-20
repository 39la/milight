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
  PropertyValue,
  Image,
  Service,
  Reject,
  Undo,
  Update,
  type Recipient,
} from "@fedify/vocab";

import {
  findActorById,
  findActorByUri,
  findActorsByIds,
  findLocalActorByUsername,
} from "../db/tables/actors.ts";
import {
  listFollowerRecipients,
  listFollowingUris,
  type FollowerRecipient,
} from "../db/tables/follows.ts";
import { findActorKeys } from "../db/tables/keys.ts";
import {
  countLocalPosts,
  findPostById,
  listPostsByActor,
} from "../db/tables/posts.ts";
import { countUsers, findUserByUsername } from "../db/tables/users.ts";
import { findFileById } from "../db/tables/files.ts";
import { canViewPost } from "../domain/visibility.ts";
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
import { postToCreate, postToObject, postToTombstone } from "./objects.ts";
import { buildNoteTags } from "./tags.ts";
import { buildNoteAttachments } from "./attachments.ts";

const builder = createFederationBuilder<Env>();

/**
 * Fedify's followers dispatcher serves both the followers collection and the
 * delivery targets for `sendActivity(..., "followers", ...)`. The inbox fields
 * are therefore required: a recipient with `inboxId: null` is skipped during
 * delivery.
 */
function followerRecipient(follower: FollowerRecipient): Recipient {
  return {
    id: new URL(follower.uri),
    inboxId: follower.inboxUrl == null ? null : new URL(follower.inboxUrl),
    endpoints:
      follower.sharedInboxUrl == null
        ? null
        : { sharedInbox: new URL(follower.sharedInboxUrl) },
  };
}

builder
  .setActorDispatcher("/users/{identifier}", async (ctx, identifier) => {
    const user = await findUserByUsername(ctx.data.DB, identifier);
    if (user == null) return null;

    const keys = await ctx.getActorKeyPairs(identifier);
    const [avatar, banner, aliases] = await Promise.all([
      user.avatar_file_id == null
        ? null
        : findFileById(ctx.data.DB, user.avatar_file_id),
      user.banner_file_id == null
        ? null
        : findFileById(ctx.data.DB, user.banner_file_id),
      findActorsByIds(ctx.data.DB, user.also_known_as),
    ]);
    const ActorClass = user.is_bot === 1 ? Service : Person;
    return new ActorClass({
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
      icon: avatar == null ? null : new Image({ url: new URL(avatar.url) }),
      image: banner == null ? null : new Image({ url: new URL(banner.url) }),
      attachments: user.fields.map(
        (field) => new PropertyValue({ name: field.name, value: field.value }),
      ),
      aliases: aliases.flatMap((actor) =>
        actor.uri == null ? [] : [new URL(actor.uri)],
      ),
      manuallyApprovesFollowers: user.is_locked === 1,
      discoverable: user.is_explorable === 1,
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
    const items = await Promise.all(
      posts.map(async (post) => {
        const [tags, attachments] = await Promise.all([
          buildNoteTags(ctx.data, post, ctx.origin),
          buildNoteAttachments(ctx.data.DB, post.id, ctx.origin),
        ]);
        const quoteUri =
          post.renote_id == null
            ? null
            : ((await findPostById(ctx.data.DB, post.renote_id))?.uri ?? null);
        return postToCreate(
          post,
          actor,
          ctx.origin,
          tags,
          attachments,
          quoteUri,
        );
      }),
    );
    return {
      items,
      nextCursor: posts.length === limit ? posts[posts.length - 1]?.id : null,
    };
  },
);

builder.setFollowersDispatcher(
  "/users/{identifier}/followers",
  async (ctx, identifier, cursor) => {
    const actor = await findLocalActorByUsername(ctx.data.DB, identifier);
    if (actor == null) return { items: [] };
    const page = await listFollowerRecipients(ctx.data.DB, actor.id, {
      cursor,
    });
    return {
      items: page.items.map(followerRecipient),
      nextCursor: page.nextCursor,
    };
  },
);

builder.setFollowingDispatcher(
  "/users/{identifier}/following",
  async (ctx, identifier, cursor) => {
    const actor = await findLocalActorByUsername(ctx.data.DB, identifier);
    if (actor == null) return { items: [] };
    const page = await listFollowingUris(ctx.data.DB, actor.id, { cursor });
    return {
      items: page.items.map((uri) => new URL(uri)),
      nextCursor: page.nextCursor,
    };
  },
);

builder
  .setObjectDispatcher(
    Note,
    "/users/{identifier}/statuses/{id}",
    async (ctx, values) => {
      const post = await findPostById(ctx.data.DB, values.id);
      if (post == null) return null;

      const actor = await findActorById(ctx.data.DB, post.actor_id);
      if (actor == null) return null;
      if (actor.preferred_username !== values.identifier) return null;

      if (post.deleted_at != null) return postToTombstone(post);
      const [tags, attachments] = await Promise.all([
        buildNoteTags(ctx.data, post, ctx.origin),
        buildNoteAttachments(ctx.data.DB, post.id, ctx.origin),
      ]);
      const quoteUri =
        post.renote_id == null
          ? null
          : ((await findPostById(ctx.data.DB, post.renote_id))?.uri ?? null);
      return postToObject(post, actor, ctx.origin, tags, attachments, quoteUri);
    },
  )
  .authorize(async (ctx, values) => {
    const post = await findPostById(ctx.data.DB, values.id);
    if (post == null) return false;
    if (post.visibility === "public" || post.visibility === "unlisted") {
      return true;
    }

    // Followers-only / direct objects require an authenticated GET. Fedify
    // verifies the HTTP signature and resolves the signer; an unsigned or
    // unverifiable request is denied.
    const signer = await ctx.getSignedKeyOwner().catch(() => null);
    const signerUri = signer?.id?.href;
    if (signerUri == null) return false;

    const viewer = await findActorByUri(ctx.data.DB, signerUri);
    return await canViewPost(ctx.data.DB, post, viewer?.id ?? null);
  });

builder.setNodeInfoDispatcher("/nodeinfo/2.1", async (ctx) => {
  const total = await countUsers(ctx.data.DB);
  const localPosts = await countLocalPosts(ctx.data.DB);
  return {
    software: {
      name: "milight",
      version: ctx.data.SOFTWARE_VERSION ?? "0.1.0",
    },
    protocols: ["activitypub"],
    services: { inbound: [], outbound: [] },
    openRegistrations: ctx.data.OPEN_REGISTRATIONS === "true",
    usage: { users: { total }, localPosts, localComments: 0 },
    metadata: {
      nodeName: ctx.data.INSTANCE_NAME ?? "milight",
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

/**
 * Built federation instances, keyed by D1 binding and origin.
 *
 * `builder.build()` is not free: it wires the queue and the D1-backed KV
 * store. Rebuilding it for every ActivityPub request and every outbound send
 * wastes CPU, and in tests it dominates the request time. Bindings are stable
 * per Worker instance, so the D1 object identifies the environment.
 */
const federations = new WeakMap<
  D1Database,
  Map<string, Promise<Federation<Env>>>
>();

export async function buildFederation(
  env: Env,
  request?: Request,
): Promise<Federation<Env>> {
  const origin = resolveOrigin(env, request);
  const build = () =>
    builder.build({
      kv: new WorkersD1KvStore(env.DB, { initialized: true }),
      queue: new WorkersMessageQueue(env.QUEUE),
      manuallyStartQueue: true,
      origin,
      userAgent: `milight/${env.SOFTWARE_VERSION ?? "0.1.0"}`,
      // Local verification lab only. cloudflare.config.ts sets the binding
      // only for `bun run dev:lab`; deployed environments leave it unset, so
      // Fedify keeps rejecting private addresses.
      allowPrivateAddress: env.ALLOW_PRIVATE_ADDRESSES === "true",
    });

  // Without a canonical origin the key can vary with the request Host, so do
  // not grow the cache from an HTTP-supplied value.
  if (env.INSTANCE_ORIGIN == null) return await build();

  let byOrigin = federations.get(env.DB);
  if (byOrigin == null) {
    byOrigin = new Map();
    federations.set(env.DB, byOrigin);
  }

  const cached = byOrigin.get(origin);
  if (cached != null) return await cached;

  const built = build();
  byOrigin.set(origin, built);

  try {
    return await built;
  } catch (error) {
    byOrigin.delete(origin);
    throw error;
  }
}
