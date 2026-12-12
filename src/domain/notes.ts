import type { ActorRecord } from "../db/tables/actors.ts";
import { findActorById } from "../db/tables/actors.ts";
import { findFilesByIds, type FileRecord } from "../db/tables/files.ts";
import { findLivePost } from "../db/tables/posts.ts";
import type { PostRecord } from "../db/tables/posts.ts";
import type { AnnounceRecord } from "../db/tables/announces.ts";
import { findUserById, type UserRecord } from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import { sendPostCreate } from "../ap/outbound.ts";
import { publishRenote } from "../api/streaming.ts";
import {
  createLocalPost,
  type PostValidationError,
  type Visibility,
} from "./posts.ts";
import { ensureLocalActor } from "./actors.ts";
import { reblogPost } from "./interactions.ts";
import { notifyNoteRecipients } from "./note-notifications.ts";
import { canViewPost } from "./visibility.ts";
import { runWithBackground, type Background } from "../lib/background.ts";

/**
 * Misskey note creation: renote, reply, and text validation.
 *
 * Failures are a closed union so the route picks the Misskey status/code.
 */

export type CreateNoteError =
  | "note_not_found"
  | "invalid_recipient"
  | "cannot_renote"
  | PostValidationError;

export interface CreateNoteInput {
  text: string;
  visibility?: Visibility;
  cw?: string;
  sensitive: boolean;
  renoteId: string | null;
  replyId: string | null;
  fileIds: string[];
  /** Misskey `localOnly`: keep the note off ActivityPub delivery. */
  localOnly?: boolean;
  /** Misskey `visibleUserIds`, used by `specified` notes. */
  visibleUserIds?: string[];
  reactionAcceptance?: string | null;
  noExtractMentions?: boolean;
  noExtractHashtags?: boolean;
  noExtractEmojis?: boolean;
  poll?: import("../db/schema.ts").PollPayload | null;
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

/**
 * Misskey clamps a reply's audience to the parent. A reply may be narrower
 * than its parent, but never wider.
 */
export function clampReplyVisibility(
  parent: PostRecord,
  requested: Visibility | undefined,
): Visibility {
  const base = requested ?? (parent.visibility as Visibility);
  switch (parent.visibility) {
    case "public":
      return base;
    case "unlisted":
      return base === "public" ? "unlisted" : base;
    case "followers":
      return base === "public" || base === "unlisted" ? "followers" : base;
    case "direct":
      return "direct";
    default:
      return base;
  }
}

/**
 * A renote/quote may not widen the target's audience. Misskey also rejects
 * renoting another user's followers-only note and any specified note.
 */
export function clampRenoteVisibility(
  target: PostRecord,
  requested: Visibility | undefined,
): Visibility {
  const base = requested ?? (target.visibility as Visibility);
  switch (target.visibility) {
    case "public":
      return base;
    case "unlisted":
      return base === "public" ? "unlisted" : base;
    case "followers":
      return base === "public" || base === "unlisted" ? "followers" : base;
    case "direct":
      return "direct";
    default:
      return base;
  }
}

/** Resolves Misskey user ids to the actor ids stored on the post. */
async function resolveVisibleActorIds(
  env: Env,
  origin: string,
  ids: readonly string[],
  knownActor: ActorRecord,
): Promise<string[] | null> {
  const resolved: string[] = [];
  for (const id of new Set(ids)) {
    if (id === knownActor.id) {
      resolved.push(knownActor.id);
      continue;
    }
    const actor =
      (await findActorById(env.DB, id)) ??
      (await findUserById(env.DB, id).then((user) =>
        user == null ? null : ensureLocalActor(env.DB, user, origin),
      ));
    if (actor == null) return null;
    resolved.push(actor.id);
  }
  return resolved;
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
    // Misskey rejects renotes of another user's followers-only note and of
    // specified notes, rather than widening their audience.
    if (renoteTarget.visibility === "direct") {
      return { ok: false, reason: "cannot_renote" };
    }
    if (
      renoteTarget.visibility === "followers" &&
      renoteTarget.actor_id !== actor.id
    ) {
      return { ok: false, reason: "cannot_renote" };
    }

    const target = renoteTarget;
    const pureRenote =
      input.text.trim() === "" &&
      input.cw == null &&
      input.replyId == null &&
      input.fileIds.length === 0 &&
      input.poll == null;

    if (pureRenote) {
      const reblog = await reblogPost(env, origin, user, actor, target, {
        background: options.background,
        localOnly: input.localOnly === true || target.local_only === 1,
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

  let visibility = input.visibility;
  if (parent != null) {
    visibility = clampReplyVisibility(parent, visibility);
  }
  if (renoteTarget != null) {
    visibility = clampRenoteVisibility(renoteTarget, visibility);
  }

  let visibleActorIds: string[] = [];
  if (visibility === "direct") {
    const requested = input.visibleUserIds ?? [];
    if (requested.length > 0) {
      const resolved = await resolveVisibleActorIds(
        env,
        origin,
        requested,
        actor,
      );
      if (resolved == null) return { ok: false, reason: "invalid_recipient" };
      visibleActorIds = resolved;
    } else if (parent != null) {
      visibleActorIds = parent.visible_actor_ids;
    }
  }

  const created = await createLocalPost(
    env.DB,
    user,
    origin,
    {
      content: input.text,
      visibility,
      summary: input.cw,
      sensitive: input.sensitive,
      inReplyToUri: parent?.uri,
      renoteId: renoteTarget?.id,
      fileIds: input.fileIds,
      localOnly: input.localOnly,
      visibleActorIds,
      reactionAcceptance: input.reactionAcceptance,
      noExtractMentions: input.noExtractMentions,
      noExtractHashtags: input.noExtractHashtags,
      poll: input.poll,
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
