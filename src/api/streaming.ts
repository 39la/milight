import {
  ANONYMOUS,
  loadNotificationViews,
  loadPostView,
} from "../domain/views.ts";
import { findLocalActorByUserId } from "../db/tables/actors.ts";
import type { ActorRecord } from "../db/tables/actors.ts";
import type { NotificationRecord } from "../db/tables/notifications.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import type { AnnounceRecord } from "../db/tables/announces.ts";
import type { PostView } from "../domain/views.ts";
import { canAnnounceToFollowers } from "../domain/visibility.ts";
import type { Env } from "../env.ts";
import { resolveOrigin } from "../lib/origin.ts";
import { presentStatus } from "./mastodon/present.ts";
import { presentNotification as presentMastodonNotification } from "./mastodon/present.ts";
import {
  presentNote,
  presentNotification,
  presentRenoteNote,
} from "./misskey/present.ts";

/**
 * Publishes a new note to the realtime hub in both wire formats.
 *
 * Per-viewer flags are anonymous; clients refresh them on the next fetch.
 * Lives in `api/` because it is pure response shaping (no Hono, no HTTP).
 */
export async function publishNote(
  env: Env,
  origin: string,
  post: PostRecord,
  isLocal: boolean,
  existingView?: PostView | null,
): Promise<void> {
  try {
    const view = existingView ?? (await loadPostView(env.DB, post, ANONYMOUS));
    if (view == null) return;

    const mastodon = presentStatus(view, origin);
    const misskey = presentNote(view);

    const stub = env.STREAMING.get(env.STREAMING.idFromName("hub"));
    await stub.fetch("https://streaming.internal/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        noteId: post.id,
        mastodon,
        misskey,
        actorId: post.actor_id,
        replyToActorId: view.replyToActorId,
        visibility: post.visibility,
        isLocal,
      }),
    });
  } catch (error) {
    console.error("failed to publish note event", { note: post.id, error });
  }
}

/**
 * Publishes a pure boost as a Misskey Note with `renote`. Mastodon boosting is
 * not sent yet because a proper `reblog` status wrapper is not implemented;
 * `mastodon: null` tells the hub to skip that wire format.
 */
export async function publishRenote(
  env: Env,
  announce: AnnounceRecord,
  target: PostRecord,
  actor: ActorRecord,
  isLocal: boolean,
): Promise<void> {
  try {
    // Never push a boost of a followers-only post to viewers beyond the
    // original post's audience (and never push direct posts at all).
    if (!canAnnounceToFollowers(target, announce.actor_id)) return;
    const view = await loadPostView(env.DB, target, ANONYMOUS);
    if (view == null) return;
    const misskey = presentRenoteNote(announce, presentNote(view), actor);

    const stub = env.STREAMING.get(env.STREAMING.idFromName("hub"));
    await stub.fetch("https://streaming.internal/publish", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        noteId: announce.id,
        mastodon: null,
        misskey,
        actorId: announce.actor_id,
        replyToActorId: null,
        visibility: target.visibility,
        isLocal,
      }),
    });
  } catch (error) {
    console.error("failed to publish renote event", {
      announce: announce.id,
      error,
    });
  }
}

/**
 * Pushes one notification to the recipient's realtime streams: the Misskey
 * `main` channel and Mastodon's `user` stream. Mention notifications also
 * produce the Misskey `mention` event the mentions timeline listens for.
 */
export async function publishNotification(
  env: Env,
  notification: NotificationRecord,
): Promise<void> {
  try {
    const recipientActor = await findLocalActorByUserId(
      env.DB,
      notification.user_id,
    );
    if (recipientActor == null) return;
    const origin = resolveOrigin(env);
    const views = await loadNotificationViews(env.DB, [notification], {
      userId: notification.user_id,
      actorId: recipientActor.id,
    });
    const view = views[0];
    if (view == null) return;
    const misskey = presentNotification(view);
    const mastodon = presentMastodonNotification(view, origin);
    if (misskey == null && mastodon == null) return;
    const stub = env.STREAMING.get(env.STREAMING.idFromName("hub"));
    await stub.fetch("https://streaming.internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId: notification.user_id,
        type: notification.type,
        notification: misskey,
        note: misskey != null && "note" in misskey ? misskey.note : null,
        mastodon,
      }),
    });
  } catch (error) {
    console.error("failed to publish notification event", {
      notification: notification.id,
      error,
    });
  }
}
