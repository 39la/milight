// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Federation } from "@fedify/fedify";
import {
  Accept,
  Activity,
  Announce,
  Create,
  Delete,
  EmojiReact,
  Follow,
  Like,
  Reject,
  Undo,
  Update,
} from "@fedify/vocab";

import type { Env } from "../env.ts";
import {
  buildCachedFederation,
  configureFederation,
  createFederationBuilderForEnv,
  createFederationCache,
} from "./federation-core.ts";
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

/**
 * Full federation instance with the inbox listeners.
 *
 * The ActivityPub HTTP surface uses this builder. Outbound-only consumers
 * (queue, API sends, remote resolution) use `federation-outbound.ts` so a
 * queue/outbound isolate never evaluates the inbox handlers.
 */
const builder = createFederationBuilderForEnv();
configureFederation(builder);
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

const cache = createFederationCache();

export async function buildFullFederation(
  env: Env,
  request?: Request,
): Promise<Federation<Env>> {
  return await buildCachedFederation(builder, cache, env, request);
}
