import {
  ANONYMOUS,
  loadNotificationViews,
  loadPostView,
} from "../domain/views.ts";
import type { ActorRecord } from "../db/actors.ts";
import type { NotificationRecord } from "../db/notifications.ts";
import type { PostRecord } from "../db/posts.ts";
import type { AnnounceRecord } from "../db/reactions.ts";
import type { PostView } from "../domain/views.ts";
import type { Env } from "../env.ts";
import { presentStatus } from "./mastodon/present.ts";
import { EMPTY_MISSKEY_COUNTS } from "../domain/accounts.ts";
import {
  presentNote,
  presentNotification,
  presentRenoteNote,
} from "./misskey/present.ts";
import { serializeNote, serializeUser } from "./misskey/serializers.ts";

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
  actor: ActorRecord,
  isLocal: boolean,
  existingView?: PostView | null,
): Promise<void> {
  try {
    const view = existingView ?? (await loadPostView(env.DB, post, ANONYMOUS));
    if (view == null) return;

    const mastodon = presentStatus(view, origin);
    const misskey = serializeNote(
      post,
      serializeUser(actor, EMPTY_MISSKEY_COUNTS),
    );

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
 * Pushes one notification onto the recipient's `main` channel. Mention
 * notifications also produce the `mention` event the client's mentions
 * timeline listens for.
 */
export async function publishNotification(
  env: Env,
  notification: NotificationRecord,
): Promise<void> {
  try {
    const views = await loadNotificationViews(
      env.DB,
      [notification],
      ANONYMOUS,
    );
    const view = views[0];
    if (view == null) return;
    const body = presentNotification(view);
    const stub = env.STREAMING.get(env.STREAMING.idFromName("hub"));
    await stub.fetch("https://streaming.internal/notify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        userId: notification.user_id,
        type: notification.type,
        notification: body,
        note: body.note ?? null,
      }),
    });
  } catch (error) {
    console.error("failed to publish notification event", {
      notification: notification.id,
      error,
    });
  }
}
