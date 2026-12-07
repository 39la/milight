import { ANONYMOUS, loadPostView } from "../domain/views.ts";
import type { ActorRecord } from "../db/actors.ts";
import type { PostRecord } from "../db/posts.ts";
import type { Env } from "../env.ts";
import { presentStatus } from "./mastodon/present.ts";
import { EMPTY_MISSKEY_COUNTS } from "../domain/accounts.ts";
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
): Promise<void> {
  try {
    const view = await loadPostView(env.DB, post, ANONYMOUS);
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
        visibility: post.visibility,
        isLocal,
      }),
    });
  } catch (error) {
    console.error("failed to publish note event", { note: post.id, error });
  }
}
