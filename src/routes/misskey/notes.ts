import { Hono } from "hono";
import type { Context } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import {
  noteCreateSchema,
  notePartialBulkSchema,
  notesByTagSchema,
  noteStateSchema,
} from "../../api/misskey/schemas.ts";
import { validate } from "../../api/validation.ts";
import {
  isValidReaction,
  parseNoteId,
  parsePagination,
  parseVisibility,
  readParams,
} from "../../api/misskey/params.ts";
import {
  presentNote,
  presentReaction,
  presentRenoteNote,
} from "../../api/misskey/present.ts";
import { publishNote } from "../../api/streaming.ts";
import { findActorById, findActorsByIds } from "../../db/actors.ts";
import {
  findLivePost,
  listAncestors,
  listDescendants,
  listPostsMentioning,
  listPostsRenoting,
  listPublicNotes,
  listPublicPosts,
  listRepliesToActor,
  type PostRecord,
} from "../../db/posts.ts";
import { findPostsByIds } from "../../db/reactions.ts";
import {
  findAnnounceById,
  listAnnouncesByPost,
  findFavourite,
  listPublicAnnounces,
} from "../../db/reactions.ts";
import { listPostIdsByTag, extractTags } from "../../db/tags.ts";
import { findFilesByIds } from "../../db/files.ts";
import { summarizeReactions } from "../../db/emoji-reactions.ts";
import {
  clearNoteReaction,
  favouritePost,
  setNoteReaction,
  unfavouritePost,
  unreblogPost,
} from "../../domain/interactions.ts";
import { createNote, type CreateNoteError } from "../../domain/notes.ts";
import { deleteLocalPost } from "../../domain/posts.ts";
import { sendPostDelete } from "../../ap/outbound.ts";
import {
  loadHomeTimeline,
  loadHybridTimeline,
} from "../../domain/timelines.ts";
import {
  loadNoteReactionViews,
  newPostView,
  type PostView,
} from "../../domain/views.ts";
import {
  filterVisiblePosts,
  findVisiblePost,
} from "../../domain/visibility.ts";
import { assertNever } from "../../lib/errors.ts";
import { booleanValue, stringValue } from "../../lib/http.ts";
import type { AppEnv } from "../../types.ts";
import {
  optionalActorId,
  renderNote,
  renderNotes,
  renderTimeline,
  requireActorSession,
  requireWriteAuth,
} from "./shared.ts";

/**
 * Note creation, lookup, timelines, reactions, favourites, and renotes.
 *
 * Existence and audience checks live in `db/` / `domain/visibility.ts`; each
 * handler keeps its guards so the HTTP mapping stays visible.
 */
export const noteRoutes = new Hono<AppEnv>();

// ---------------------------------------------------------------- creation

// TODO: `poll` and `visibleUserIds` are also ignored.
// TODO: `fileIds` is ignored; media upload is not implemented.
noteRoutes.post("/notes/create", async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const parsed = validate(noteCreateSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const input = parsed.value;
  const visibility =
    input.visibility == null ? undefined : parseVisibility(input.visibility);
  if (visibility === "invalid") {
    return misskeyError(c, "INVALID_PARAM", "Invalid visibility.");
  }

  const fileIds = input.fileIds ?? [];
  if (fileIds.length > 0) {
    const files = await findFilesByIds(c.env.DB, fileIds);
    if (
      files.length !== fileIds.length ||
      files.some((file) => file.user_id !== auth.user.id)
    ) {
      return misskeyError(c, "INVALID_PARAM", "Invalid fileIds.");
    }
  }

  const result = await createNote(c.env, auth.origin, auth.user, auth.actor, {
    text: input.text ?? "",
    visibility,
    cw: input.cw ?? undefined,
    sensitive: input.sensitive ?? false,
    renoteId: input.renoteId ?? null,
    replyId: input.replyId ?? null,
    fileIds,
  });
  if (!result.ok) return createNoteError(c, result.reason);

  if (result.kind === "renote") {
    const original = await renderNoteOrThrow(c, result.target, auth.actor.id);
    return c.json({
      createdNote: presentRenoteNote(result.announce, original, auth.actor),
    });
  }

  // Build the response view directly: a new post has no interactions and the
  // author has no viewer state on it, so loading it back from D1 is wasted CPU.
  let view: PostView | null = null;
  if (result.renote == null) {
    view = newPostView(result.note, auth.actor, {
      replyToActorId: result.parent?.actor_id ?? null,
      tags: extractTags(input.text ?? ""),
      files: result.files,
    });
  } else {
    const renoteActor = await findActorById(c.env.DB, result.renote.actor_id);
    if (renoteActor != null) {
      view = newPostView(result.note, auth.actor, {
        replyToActorId: result.parent?.actor_id ?? null,
        renote: { post: result.renote, actor: renoteActor },
        tags: extractTags(input.text ?? ""),
        files: result.files,
      });
    }
  }
  if (view == null) {
    await publishNote(c.env, auth.origin, result.note, true);
    return c.json({
      createdNote: await renderNoteOrThrow(c, result.note, auth.actor.id),
    });
  }

  await publishNote(c.env, auth.origin, result.note, true, view);
  return c.json({ createdNote: presentNote(view) });
});
noteRoutes.post("/notes/delete", async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const note = await findLivePost(c.env.DB, noteId);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  const deleted = await deleteLocalPost(c.env.DB, note.id, auth.actor.id);
  if (deleted == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }
  await sendPostDelete(c.env, auth.origin, auth.user, deleted, auth.actor);
  return c.json({});
});

// ------------------------------------------------------------------- reads

noteRoutes.post("/notes/show", async (c) => {
  const params = await readParams(c);
  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const viewer = await optionalActorId(c, params);
  const note = await findVisiblePost(c.env.DB, noteId, viewer);
  if (note != null) {
    return c.json(await renderNoteOrThrow(c, note, viewer));
  }

  // Renotes have their own ids; resolve them as a Note wrapping the original.
  const announce = await findAnnounceById(c.env.DB, noteId);
  if (announce != null) {
    const target = await findVisiblePost(c.env.DB, announce.post_id, viewer);
    const actor = await findActorById(c.env.DB, announce.actor_id);
    if (target != null && actor != null) {
      return c.json(
        presentRenoteNote(
          announce,
          await renderNoteOrThrow(c, target, viewer),
          actor,
        ),
      );
    }
  }
  return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
});

/**
 * `/notes/show-partial-bulk`. The client asks for reaction diffs after a
 * timeline refresh. Notes that no longer exist are dropped.
 */
noteRoutes.post("/notes/show-partial-bulk", async (c) => {
  const params = await readParams(c);
  const parsed = validate(notePartialBulkSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const noteIds = parsed.value.noteIds;

  const viewer = await optionalActorId(c, params);
  const byId = await findPostsByIds(c.env.DB, noteIds);
  const ids = noteIds.filter((id) => {
    const post = byId.get(id);
    return post != null && post.deleted_at == null;
  });
  const reactions = await summarizeReactions(c.env.DB, ids, viewer);
  return c.json(
    ids.map((id) => ({
      id,
      reactions: reactions.get(id)?.byEmoji ?? {},
      reactionEmojis: {},
    })),
  );
});

/** `/notes/state`: viewer-specific favourite / thread-mute flags. */
noteRoutes.post("/notes/state", async (c) => {
  const params = await readParams(c);
  const auth = await requireActorSession(c, params);
  if (auth instanceof Response) return auth;

  const parsed = validate(noteStateSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const note = await findVisiblePost(
    c.env.DB,
    parsed.value.noteId,
    auth.actor.id,
  );
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  const favourite = await findFavourite(c.env.DB, auth.actor.id, note.id);
  // TODO: thread muting is not modelled yet; the client only needs the flag.
  return c.json({
    isFavorited: favourite != null,
    isMutedThread: false,
  });
});

noteRoutes.post("/notes", async (c) => {
  const params = await readParams(c);
  const viewer = await optionalActorId(c, params);
  const localOnly =
    booleanValue(params.localOnly) || booleanValue(params.local);
  const host = stringValue(params, "host");
  const reply = "reply" in params ? booleanValue(params.reply) : undefined;
  const renote = "renote" in params ? booleanValue(params.renote) : undefined;
  const withFiles =
    "withFiles" in params ? booleanValue(params.withFiles) : undefined;
  const poll = "poll" in params ? booleanValue(params.poll) : undefined;

  // Media and polls are not implemented: only the "none" side is meaningful.
  if (withFiles === true || poll === true) return c.json([]);

  const posts = await listPublicNotes(c.env.DB, {
    ...parsePagination(params, 20, 100),
    localOnly: host == null && localOnly,
    host: host ?? undefined,
    reply,
    renote,
  });
  return c.json(await renderNotes(c, posts, viewer));
});

noteRoutes.post("/notes/children", async (c) => {
  const params = await readParams(c);
  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const viewer = await optionalActorId(c, params);
  const note = await findVisiblePost(c.env.DB, noteId, viewer);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  const pagination = parsePagination(params, 10, 100);
  const children = await listDescendants(c.env.DB, note.id, {
    limit: pagination.limit,
    maxId: pagination.maxId,
  });
  return c.json(
    await renderNotes(
      c,
      await filterVisiblePosts(c.env.DB, children, viewer),
      viewer,
    ),
  );
});

noteRoutes.post("/notes/conversation", async (c) => {
  const params = await readParams(c);
  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const viewer = await optionalActorId(c, params);
  const note = await findVisiblePost(c.env.DB, noteId, viewer);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  // Misskey returns the reply chain (ancestors), nearest parent first.
  const ancestors = (await listAncestors(c.env.DB, note)).reverse();
  return c.json(
    await renderNotes(
      c,
      await filterVisiblePosts(c.env.DB, ancestors, viewer),
      viewer,
    ),
  );
});

// -------------------------------------------------------------- timelines

noteRoutes.post("/notes/timeline", async (c) => {
  const params = await readParams(c);
  const auth = await requireActorSession(c, params);
  if (auth instanceof Response) return auth;

  const pagination = parsePagination(params, 20, 100);
  const page = await loadHomeTimeline(c.env.DB, auth.actor.id, pagination);
  return c.json(
    await renderTimeline(
      c,
      page.posts,
      page.announces,
      auth.actor.id,
      pagination.limit,
    ),
  );
});

noteRoutes.post("/notes/local-timeline", async (c) => {
  const params = await readParams(c);
  const viewer = await optionalActorId(c, params);
  const pagination = parsePagination(params, 20, 100);
  const [posts, announces] = await Promise.all([
    listPublicPosts(c.env.DB, { ...pagination, localOnly: true }),
    listPublicAnnounces(c.env.DB, { ...pagination, localOnly: true }),
  ]);
  return c.json(
    await renderTimeline(c, posts, announces, viewer, pagination.limit),
  );
});

noteRoutes.post("/notes/global-timeline", async (c) => {
  const params = await readParams(c);
  const viewer = await optionalActorId(c, params);
  const pagination = parsePagination(params, 20, 100);
  const [posts, announces] = await Promise.all([
    listPublicPosts(c.env.DB, pagination),
    listPublicAnnounces(c.env.DB, pagination),
  ]);
  return c.json(
    await renderTimeline(c, posts, announces, viewer, pagination.limit),
  );
});

noteRoutes.post("/notes/hybrid-timeline", async (c) => {
  const params = await readParams(c);
  const auth = await requireActorSession(c, params);
  if (auth instanceof Response) return auth;

  const pagination = parsePagination(params, 20, 100);
  const page = await loadHybridTimeline(c.env.DB, auth.actor.id, pagination);
  return c.json(
    await renderTimeline(
      c,
      page.posts,
      page.announces,
      auth.actor.id,
      pagination.limit,
    ),
  );
});

/**
 * `/notes/featured`. There is no curation yet, so this is the newest public
 * local notes, which is what the welcome timeline and explore page expect.
 */
async function featuredNotes(c: Context<AppEnv>) {
  const params = await readParams(c);
  const viewer = await optionalActorId(c, params);
  const posts = await listPublicPosts(c.env.DB, {
    ...parsePagination(params, 10, 50),
    localOnly: true,
  });
  return c.json(await renderNotes(c, posts, viewer));
}

noteRoutes.post("/notes/featured", featuredNotes);
noteRoutes.get("/notes/featured", featuredNotes);

/** `/notes/search-by-tag`: the tag timeline. */
async function notesByTag(c: Context<AppEnv>) {
  const params = await readParams(c);
  const parsed = validate(notesByTagSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const input = parsed.value;

  const viewer = await optionalActorId(c, params);
  const ids = await listPostIdsByTag(c.env.DB, input.tag, {
    limit: Math.min(Math.max(input.limit ?? 20, 1), 100),
    maxId: input.untilId,
    sinceId: input.sinceId,
  });
  const byId = await findPostsByIds(c.env.DB, ids);
  const posts = ids.flatMap((id) => {
    const post = byId.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  return c.json(await renderNotes(c, posts, viewer));
}

noteRoutes.post("/notes/search-by-tag", notesByTag);
noteRoutes.get("/notes/search-by-tag", notesByTag);

noteRoutes.post("/notes/mentions", async (c) => {
  const params = await readParams(c);
  const auth = await requireActorSession(c, params);
  if (auth instanceof Response) return auth;

  const posts = await listPostsMentioning(
    c.env.DB,
    auth.user.username,
    parsePagination(params, 20, 100),
  );
  return c.json(await renderNotes(c, posts, auth.actor.id));
});

noteRoutes.post("/notes/replies", async (c) => {
  const params = await readParams(c);
  const auth = await requireActorSession(c, params);
  if (auth instanceof Response) return auth;

  const posts = await listRepliesToActor(
    c.env.DB,
    auth.actor.id,
    parsePagination(params, 20, 100),
  );
  return c.json(await renderNotes(c, posts, auth.actor.id));
});

// ------------------------------------------------------------ interactions

noteRoutes.post("/notes/reactions", async (c) => {
  const params = await readParams(c);
  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const viewer = await optionalActorId(c, params);
  const note = await findVisiblePost(c.env.DB, noteId, viewer);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  const views = await loadNoteReactionViews(
    c.env.DB,
    note.id,
    parsePagination(params, 20, 100).limit,
  );
  return c.json(views.map((view) => presentReaction(view)));
});

noteRoutes.post("/notes/reactions/create", async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const reaction = stringValue(params, "reaction");
  if (reaction == null || !isValidReaction(reaction)) {
    return misskeyError(c, "INVALID_PARAM", "Invalid reaction.");
  }
  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const note = await findVisiblePost(c.env.DB, noteId, auth.actor.id);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  const changed = await setNoteReaction(
    c.env,
    auth.user,
    auth.actor,
    note,
    reaction,
  );
  if (!changed) {
    return misskeyError(c, "ALREADY_REACTED", "Already reacted.", 400);
  }
  return c.json({});
});

noteRoutes.post("/notes/reactions/delete", async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const note = await findLivePost(c.env.DB, noteId);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  await clearNoteReaction(c.env, auth.actor, note);
  return c.json({});
});

noteRoutes.post("/notes/favorites/create", async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const note = await findVisiblePost(c.env.DB, noteId, auth.actor.id);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  await favouritePost(c.env, auth.origin, auth.user, auth.actor, note, {
    notify: false,
  });
  return c.json({});
});

noteRoutes.post("/notes/favorites/delete", async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const note = await findLivePost(c.env.DB, noteId);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  await unfavouritePost(c.env, auth.origin, auth.user, auth.actor, note);
  return c.json({});
});

noteRoutes.post("/notes/renotes", async (c) => {
  const params = await readParams(c);
  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const viewer = await optionalActorId(c, params);
  const note = await findVisiblePost(c.env.DB, noteId, viewer);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  const pagination = parsePagination(params, 20, 100);
  const [rows, quotes, original] = await Promise.all([
    listAnnouncesByPost(c.env.DB, note.id, pagination.limit),
    listPostsRenoting(c.env.DB, note.id, pagination),
    renderNote(c, note, viewer),
  ]);
  if (original == null) return c.json([]);
  const visibleQuotes = await filterVisiblePosts(c.env.DB, quotes, viewer);
  const quoteNotes = await renderNotes(c, visibleQuotes, viewer);
  const actors = await findActorsByIds(c.env.DB, [
    ...new Set(rows.map((row) => row.actor_id)),
  ]);
  const actorById = new Map(actors.map((actor) => [actor.id, actor]));
  const renoteNotes = rows.flatMap((row) => {
    const actor = actorById.get(row.actor_id);
    return actor == null ? [] : [presentRenoteNote(row, original, actor)];
  });
  return c.json(
    [...quoteNotes, ...renoteNotes]
      .sort((a, b) => String(b.id).localeCompare(String(a.id)))
      .slice(0, pagination.limit),
  );
});

noteRoutes.post("/notes/unrenote", async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const noteId = parseNoteId(params);
  if (noteId == null) {
    return misskeyError(c, "INVALID_PARAM", "noteId is required.");
  }
  const note = await findLivePost(c.env.DB, noteId);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }

  await unreblogPost(c.env, auth.origin, auth.user, auth.actor, note);
  return c.json({});
});

// ----------------------------------------------------------------- helpers

function createNoteError(
  c: Context<AppEnv>,
  reason: CreateNoteError,
): Response {
  switch (reason) {
    case "note_not_found":
      return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
    case "empty_content":
      return misskeyError(c, "INVALID_PARAM", "text is required.");
    case "content_too_long":
      return misskeyError(c, "INVALID_PARAM", "text is too long.");
    default:
      return assertNever(reason);
  }
}

async function renderNoteOrThrow(
  c: Context<AppEnv>,
  post: PostRecord,
  viewerActorId: string | null,
): Promise<Record<string, unknown>> {
  const note = await renderNote(c, post, viewerActorId);
  if (note == null) throw new Error(`note ${post.id} has no author`);
  return note;
}
