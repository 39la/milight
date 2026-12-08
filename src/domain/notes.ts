import type { ActorRecord } from "../db/tables/actors.ts";
import { findFilesByIds, type FileRecord } from "../db/tables/files.ts";
import { findLivePost } from "../db/tables/posts.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import type { AnnounceRecord } from "../db/tables/announces.ts";
import type { UserRecord } from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import { sendPostCreate } from "../ap/outbound.ts";
import { publishRenote } from "../api/streaming.ts";
import {
  createLocalPost,
  type PostValidationError,
  type Visibility,
} from "./posts.ts";
import { reblogPost } from "./interactions.ts";
import { notifyNoteRecipients } from "./note-notifications.ts";
import { canViewPost } from "./visibility.ts";
import { runWithBackground, type Background } from "../lib/background.ts";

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
  fileIds: string[];
}

export type CreateNoteResult =
  | {
      ok: true;
      kind: "note";
      note: PostRecord;
      /** Parent note when this was a reply, for a query-free response view. */
      parent: PostRecord | null;
      /** Quote target when this was a quote, for a query-free response view. */
      renote: PostRecord | null;
      /** Attached drive files. */
      files: FileRecord[];
    }
  | {
      ok: true;
      kind: "renote";
      announce: AnnounceRecord;
      target: PostRecord;
    }
  | { ok: false; reason: CreateNoteError };

export interface CreateNoteOptions {
  background?: Background;
}

export async function createNote(
  env: Env,
  origin: string,
  user: UserRecord,
  actor: ActorRecord,
  input: CreateNoteInput,
  options: CreateNoteOptions = {},
): Promise<CreateNoteResult> {
  let renoteTarget: PostRecord | null = null;
  if (input.renoteId != null) {
    renoteTarget = await findLivePost(env.DB, input.renoteId);
    if (renoteTarget == null) return { ok: false, reason: "note_not_found" };
    if (!(await canViewPost(env.DB, renoteTarget, actor.id))) {
      return { ok: false, reason: "note_not_found" };
    }
    const target = renoteTarget;

    // Text plus a renote target is a quote; it is stored as a local post.
    // No text is a pure renote, stored in `announces`.
    if (input.text.trim() === "") {
      const reblog = await reblogPost(env, origin, user, actor, target, {
        background: options.background,
      });
      if (reblog == null) return { ok: false, reason: "note_not_found" };
      const announce = reblog.announce;
      if (reblog.created) {
        await runWithBackground(
          options.background,
          () =>
            publishRenote(env, announce, target, actor, actor.domain == null),
          "publish renote",
        );
      }
      return { ok: true, kind: "renote", announce, target };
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

  const created = await createLocalPost(
    env.DB,
    user,
    origin,
    {
      content: input.text,
      // Replies inherit the parent's audience unless the client overrides it.
      visibility:
        input.visibility ?? (parent?.visibility as Visibility | undefined),
      summary: input.cw,
      sensitive: input.sensitive,
      inReplyToUri: parent?.uri,
      renoteId: renoteTarget?.id,
      fileIds: input.fileIds,
    },
    actor,
  );
  if (!created.ok) return { ok: false, reason: created.reason };

  const files =
    input.fileIds.length === 0
      ? []
      : await findFilesByIds(env.DB, input.fileIds);

  await runWithBackground(
    options.background,
    () =>
      notifyNoteRecipients(env, origin, user, actor, created.post, {
        replyTo: parent,
        quoteOf: renoteTarget,
      }),
    "note notifications",
  );
  await runWithBackground(
    options.background,
    () => sendPostCreate(env, origin, user, created.post, actor),
    "post create delivery",
  );
  return {
    ok: true,
    kind: "note",
    note: created.post,
    parent,
    renote: renoteTarget,
    files,
  };
}
