import type { ActorRecord } from "../db/actors.ts";
import { findLivePost } from "../db/posts.ts";
import type { PostRecord } from "../db/posts.ts";
import { findAnnounce, type AnnounceRecord } from "../db/reactions.ts";
import type { UserRecord } from "../db/users.ts";
import type { Env } from "../env.ts";
import { sendPostCreate } from "../ap/outbound.ts";
import {
  createLocalPost,
  type PostValidationError,
  type Visibility,
} from "./posts.ts";
import { reblogPost } from "./interactions.ts";
import { canViewPost } from "./visibility.ts";

/**
 * Misskey note creation: renote, reply, and text validation.
 *
 * Failures are a closed union so the route picks the Misskey status/code.
 */

export type CreateNoteError = "note_not_found" | PostValidationError;

export interface CreateNoteInput {
  text: string;
  visibility?: Visibility;
  cw?: string;
  sensitive: boolean;
  renoteId: string | null;
  replyId: string | null;
}

export type CreateNoteResult =
  | { ok: true; kind: "note"; note: PostRecord }
  | {
      ok: true;
      kind: "renote";
      announce: AnnounceRecord;
      target: PostRecord;
    }
  | { ok: false; reason: CreateNoteError };

export async function createNote(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  input: CreateNoteInput,
): Promise<CreateNoteResult> {
  let renoteTarget: PostRecord | null = null;
  if (input.renoteId != null) {
    renoteTarget = await findLivePost(env.DB, input.renoteId);
    if (renoteTarget == null) return { ok: false, reason: "note_not_found" };
    if (!(await canViewPost(env.DB, renoteTarget, actor.id))) {
      return { ok: false, reason: "note_not_found" };
    }

    // Text plus a renote target is a quote; it is stored as a local post.
    // No text is a pure renote, stored in `announces`.
    if (input.text.trim() === "") {
      await reblogPost(env, origin, user, actor, renoteTarget);
      const announce = await findAnnounce(env.DB, actor.id, renoteTarget.id);
      if (announce == null) return { ok: false, reason: "note_not_found" };
      return { ok: true, kind: "renote", announce, target: renoteTarget };
    }
  }

  let parent = null as Awaited<ReturnType<typeof findLivePost>>;
  if (input.replyId != null) {
    parent = await findLivePost(env.DB, input.replyId);
    if (parent == null) return { ok: false, reason: "note_not_found" };
    if (!(await canViewPost(env.DB, parent, actor.id))) {
      return { ok: false, reason: "note_not_found" };
    }
  }

  const created = await createLocalPost(env.DB, user, origin, {
    content: input.text,
    // Replies inherit the parent's audience unless the client overrides it.
    visibility:
      input.visibility ?? (parent?.visibility as Visibility | undefined),
    summary: input.cw,
    sensitive: input.sensitive,
    inReplyToUri: parent?.uri,
    renoteId: renoteTarget?.id,
  });
  if (!created.ok) return { ok: false, reason: created.reason };

  await sendPostCreate(env, origin, user, created.post, actor);
  return { ok: true, kind: "note", note: created.post };
}
