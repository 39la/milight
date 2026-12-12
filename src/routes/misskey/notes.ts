import { Hono } from "hono";
import type { Context } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import type { MisskeyNote } from "../../api/misskey/serializers.ts";
import {
  globalTimelineSchema,
  homeTimelineSchema,
  hybridTimelineSchema,
  localTimelineSchema,
  noteCreateSchema,
  notesSearchSchema,
  notePartialBulkSchema,
  notesByTagSchema,
  noteReactionCreateSchema,
  noteStateSchema,
  notesChildrenSchema,
  notesConversationSchema,
  notesMentionsSchema,
  notesReactionsSchema,
  pollVoteSchema,
  notesRenotesSchema,
} from "../../api/misskey/schemas.ts";
import { misskeyJson, misskeyQuery } from "../../api/misskey/validator.ts";
import {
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
import { findActorById, findActorsByIds } from "../../db/tables/actors.ts";
import {
  findLivePost,
  findPostById,
  listAncestors,
  listDescendants,
  listPostsMentioningActor,
  listPostsRenoting,
  listPublicNotes,
  listPublicPosts,
  listRepliesToPost,
  type PostRecord,
} from "../../db/tables/posts.ts";
import {
  findAnnounceById,
  listAnnouncesByPost,
  listPublicAnnounces,
} from "../../db/tables/announces.ts";
import { findFavourite } from "../../db/tables/favourites.ts";
import { listFollowingActors } from "../../db/tables/follows.ts";
import { addPollVote, loadPollVotes } from "../../db/tables/polls.ts";
import { findPostsByIds } from "../../db/tables/posts.ts";
import {
  extractTags,
  listPostIdsByTag,
  listPostIdsByTagQuery,
} from "../../db/tables/tags.ts";
import { findFilesByIds, listPostIdsWithFiles } from "../../db/tables/files.ts";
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
  loadPostViews,
  newPostView,
  type PostView,
} from "../../domain/views.ts";
import {
  filterVisiblePosts,
  findVisiblePost,
} from "../../domain/visibility.ts";
import { assertNever } from "../../lib/errors.ts";
import { requestBackground } from "../../lib/background.ts";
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

// TODO: polls are local-only; ActivityPub `Question`/`Vote` is not sent yet.
noteRoutes.post("/notes/create", misskeyJson(noteCreateSchema), async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const background = requestBackground(c);
  const input = c.req.valid("json");
  const visibility =
    input.visibility == null ? undefined : parseVisibility(input.visibility);
  if (visibility === "invalid") {
    return misskeyError(c, "INVALID_PARAM", "Invalid visibility.");
  }

  if (input.poll?.expiresAt != null && input.poll.expiresAt <= Date.now()) {
    return misskeyError(
      c,
      "CANNOT_CREATE_ALREADY_EXPIRED_POLL",
      "Poll is already expired.",
      400,
    );
  }

  const fileIds = input.fileIds ?? input.mediaIds ?? [];
  if (fileIds.length > 0) {
    const files = await findFilesByIds(c.env.DB, fileIds);
    if (
      files.length !== fileIds.length ||
      files.some((file) => file.user_id !== auth.user.id)
    ) {
      return misskeyError(c, "INVALID_PARAM", "Invalid fileIds.");
    }
  }

  const result = await createNote(
    c.env,
    auth.origin,
    auth.user,
    auth.actor,
    {
      text: input.text ?? "",
      visibility,
      cw: input.cw ?? undefined,
      sensitive: input.sensitive ?? false,
      renoteId: input.renoteId ?? null,
      replyId: input.replyId ?? null,
      fileIds,
      localOnly: input.localOnly === true,
      visibleUserIds: input.visibleUserIds ?? [],
      reactionAcceptance: input.reactionAcceptance ?? null,
      noExtractMentions: input.noExtractMentions === true,
      noExtractHashtags: input.noExtractHashtags === true,
      poll:
        input.poll == null
          ? null
          : {
              choices: input.poll.choices,
              multiple: input.poll.multiple === true,
              expiresAt:
                input.poll.expiredAfter != null
                  ? Date.now() + input.poll.expiredAfter
                  : (input.poll.expiresAt ?? null),
            },
    },
    { background },
  );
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
    await background(
      () => publishNote(c.env, auth.origin, result.note, true),
      "publish note",
    );
    return c.json({
      createdNote: await renderNoteOrThrow(c, result.note, auth.actor.id),
    });
  }

  await background(
    () => publishNote(c.env, auth.origin, result.note, true, view),
    "publish note",
  );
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

  const deleted = await deleteLocalPost(c.env.DB, noteId, auth.actor.id);
  if (deleted != null) {
    await requestBackground(c)(
      () => sendPostDelete(c.env, auth.origin, auth.user, deleted, auth.actor),
      "post delete delivery",
    );
    return c.body(null, 204);
  }

  // The official client un-renotes by deleting the wrapper Note id. Pure
  // renotes live in `announces`, so resolve that id here as well.
  const announce = await findAnnounceById(c.env.DB, noteId);
  if (announce == null || announce.actor_id !== auth.actor.id) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }
  const target = await findPostById(c.env.DB, announce.post_id);
  if (target == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }
  await unreblogPost(c.env, auth.origin, auth.user, auth.actor, target, {
    background: requestBackground(c),
  });
  return c.body(null, 204);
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
noteRoutes.post(
  "/notes/show-partial-bulk",
  misskeyJson(notePartialBulkSchema),
  async (c) => {
    const params = await readParams(c);
    const noteIds = c.req.valid("json").noteIds;

    const viewer = await optionalActorId(c, params);
    const byId = await findPostsByIds(c.env.DB, noteIds);
    const visible = await filterVisiblePosts(
      c.env.DB,
      [...byId.values()],
      viewer,
    );
    const views = await loadPostViews(c.env.DB, visible, {
      userId: null,
      actorId: viewer,
    });
    return c.json(
      views.map((view) => ({
        id: view.post.id,
        reactions: view.reactions.byEmoji,
        reactionEmojis: view.reactionEmojis,
      })),
    );
  },
);

/** `/notes/state`: viewer-specific favourite / thread-mute flags. */
noteRoutes.post("/notes/state", misskeyJson(noteStateSchema), async (c) => {
  const params = await readParams(c);
  const auth = await requireActorSession(c, params);
  if (auth instanceof Response) return auth;

  const note = await findVisiblePost(
    c.env.DB,
    c.req.valid("json").noteId,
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

noteRoutes.post("/notes", misskeyJson(notesSearchSchema), async (c) => {
  const params = await readParams(c);
  const viewer = await optionalActorId(c, params);
  const input = c.req.valid("json");
  const localOnly = input.localOnly === true || input.local === true;

  // Polls are not modelled; `poll: true` has no rows to return.
  if (input.poll === true) return c.json([]);

  const posts = await listPublicNotes(c.env.DB, {
    ...parsePagination(params, 10, 100),
    localOnly: input.host == null && localOnly,
    host: input.host,
    reply: input.reply,
    renote: input.renote,
    files: input.withFiles,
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
  const children = await listDescendants(c.env.DB, note.id, pagination);
  return c.json(
    await renderNotes(
      c,
      await filterVisiblePosts(c.env.DB, children, viewer),
      viewer,
    ),
  );
});

noteRoutes.post(
  "/notes/conversation",
  misskeyJson(notesConversationSchema),
  async (c) => {
    const params = await readParams(c);
    const input = c.req.valid("json");
    const viewer = await optionalActorId(c, params);
    const note = await findVisiblePost(c.env.DB, input.noteId, viewer);
    if (note == null) {
      return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
    }

    // Misskey returns the reply chain (ancestors), nearest parent first.
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 100);
    const offset = Math.max(input.offset ?? 0, 0);
    const ancestors = (await listAncestors(c.env.DB, note))
      .reverse()
      .slice(offset, offset + limit);
    return c.json(
      await renderNotes(
        c,
        await filterVisiblePosts(c.env.DB, ancestors, viewer),
        viewer,
      ),
    );
  },
);

// -------------------------------------------------------------- timelines

async function filterHomeAnnounces(
  c: Context<AppEnv>,
  announces: import("../../db/tables/announces.ts").AnnounceWithPost[],
  viewerActorId: string,
  input: {
    includeMyRenotes?: boolean;
    includeRenotedMyNotes?: boolean;
    includeLocalRenotes?: boolean;
  },
): Promise<import("../../db/tables/announces.ts").AnnounceWithPost[]> {
  if (
    input.includeMyRenotes !== false &&
    input.includeRenotedMyNotes !== false &&
    input.includeLocalRenotes !== false
  ) {
    return announces;
  }
  const targets = await findPostsByIds(
    c.env.DB,
    announces.map((announce) => announce.post_id),
  );
  return announces.filter((announce) => {
    const target = targets.get(announce.post_id);
    if (target == null) return false;
    if (
      input.includeMyRenotes === false &&
      announce.actor_id === viewerActorId
    ) {
      return false;
    }
    if (
      input.includeRenotedMyNotes === false &&
      target.actor_id === viewerActorId
    ) {
      return false;
    }
    if (input.includeLocalRenotes === false && target.is_local === 1) {
      return false;
    }
    return true;
  });
}

async function onlyAnnouncesWithFiles(
  c: Context<AppEnv>,
  announces: import("../../db/tables/announces.ts").AnnounceWithPost[],
): Promise<import("../../db/tables/announces.ts").AnnounceWithPost[]> {
  const withFiles = await listPostIdsWithFiles(
    c.env.DB,
    announces.map((announce) => announce.post_id),
  );
  return announces.filter((announce) => withFiles.has(announce.post_id));
}

noteRoutes.post(
  "/notes/timeline",
  misskeyJson(homeTimelineSchema),
  async (c) => {
    const params = await readParams(c);
    const auth = await requireActorSession(c, params);
    if (auth instanceof Response) return auth;

    const input = c.req.valid("json");
    const pagination = parsePagination(params, 10, 100);
    const page = await loadHomeTimeline(c.env.DB, auth.actor.id, {
      ...pagination,
      onlyWithFiles: input.withFiles === true,
    });
    return c.json(
      await renderTimeline(
        c,
        page.posts,
        input.withRenotes === false
          ? []
          : input.withFiles === true
            ? await filterHomeAnnounces(
                c,
                await onlyAnnouncesWithFiles(c, page.announces),
                auth.actor.id,
                input,
              )
            : await filterHomeAnnounces(
                c,
                page.announces,
                auth.actor.id,
                input,
              ),
        auth.actor.id,
        pagination.limit,
        pagination.ascending,
      ),
    );
  },
);

noteRoutes.post(
  "/notes/local-timeline",
  misskeyJson(localTimelineSchema),
  async (c) => {
    const params = await readParams(c);
    const viewer = await optionalActorId(c, params);
    const input = c.req.valid("json");
    if (input.withReplies === true && input.withFiles === true) {
      return misskeyError(
        c,
        "BOTH_WITH_REPLIES_AND_WITH_FILES",
        "Specifying both withReplies and withFiles is not supported",
        400,
      );
    }
    const pagination = parsePagination(params, 10, 100);
    const options = {
      ...pagination,
      localOnly: true,
      withReplies: input.withReplies === true,
      onlyWithFiles: input.withFiles === true,
    };
    const [posts, announces] = await Promise.all([
      listPublicPosts(c.env.DB, options),
      input.withRenotes === false
        ? Promise.resolve([])
        : listPublicAnnounces(c.env.DB, options),
    ]);
    return c.json(
      await renderTimeline(
        c,
        posts,
        announces,
        viewer,
        pagination.limit,
        pagination.ascending,
      ),
    );
  },
);

noteRoutes.post(
  "/notes/global-timeline",
  misskeyJson(globalTimelineSchema),
  async (c) => {
    const params = await readParams(c);
    const viewer = await optionalActorId(c, params);
    const input = c.req.valid("json");
    const pagination = parsePagination(params, 10, 100);
    const options = {
      ...pagination,
      onlyWithFiles: input.withFiles === true,
    };
    const [posts, announces] = await Promise.all([
      listPublicPosts(c.env.DB, options),
      input.withRenotes === false
        ? Promise.resolve([])
        : listPublicAnnounces(c.env.DB, options),
    ]);
    return c.json(
      await renderTimeline(
        c,
        posts,
        announces,
        viewer,
        pagination.limit,
        pagination.ascending,
      ),
    );
  },
);

noteRoutes.post(
  "/notes/hybrid-timeline",
  misskeyJson(hybridTimelineSchema),
  async (c) => {
    const params = await readParams(c);
    const auth = await requireActorSession(c, params);
    if (auth instanceof Response) return auth;
    const input = c.req.valid("json");
    if (input.withReplies === true && input.withFiles === true) {
      return misskeyError(
        c,
        "BOTH_WITH_REPLIES_AND_WITH_FILES",
        "Specifying both withReplies and withFiles is not supported",
        400,
      );
    }

    const pagination = parsePagination(params, 10, 100);
    const page = await loadHybridTimeline(c.env.DB, auth.actor.id, {
      ...pagination,
      withReplies: input.withReplies === true,
      onlyWithFiles: input.withFiles === true,
    });
    return c.json(
      await renderTimeline(
        c,
        page.posts,
        input.withRenotes === false
          ? []
          : input.withFiles === true
            ? await filterHomeAnnounces(
                c,
                await onlyAnnouncesWithFiles(c, page.announces),
                auth.actor.id,
                input,
              )
            : await filterHomeAnnounces(
                c,
                page.announces,
                auth.actor.id,
                input,
              ),
        auth.actor.id,
        pagination.limit,
        pagination.ascending,
      ),
    );
  },
);

/**
 * `/notes/featured`. There is no curation yet, so this is the newest public
 * local notes, which is what the welcome timeline and explore page expect.
 */
async function featuredNotes(c: Context<AppEnv>) {
  const params = await readParams(c);
  // Channels are not modelled; a channel-scoped featured timeline is empty.
  if (params.channelId != null && params.channelId !== "") return c.json([]);
  const viewer = await optionalActorId(c, params);
  const posts = await listPublicPosts(c.env.DB, {
    ...parsePagination(params, 10, 100),
    localOnly: true,
    withReplies: false,
  });
  return c.json(await renderNotes(c, posts, viewer));
}

noteRoutes.post("/notes/featured", featuredNotes);
noteRoutes.get("/notes/featured", featuredNotes);

/** `/notes/search-by-tag`: the tag timeline. */
async function notesByTag(
  c: Context<AppEnv>,
  input: import("valibot").InferOutput<typeof notesByTagSchema>,
) {
  const viewer = await optionalActorId(c, await readParams(c));
  if (input.poll === true) return c.json([]);
  const limit = Math.min(Math.max(input.limit ?? 10, 1), 100);
  const ids =
    input.tag != null
      ? await listPostIdsByTag(c.env.DB, input.tag, {
          limit: Math.min(limit * 4, 100),
          maxId: input.untilId,
          sinceId: input.sinceId,
        })
      : await listPostIdsByTagQuery(c.env.DB, input.query ?? [], {
          limit: Math.min(limit * 4, 100),
          maxId: input.untilId,
          sinceId: input.sinceId,
        });
  const byId = await findPostsByIds(c.env.DB, ids);
  let posts = ids.flatMap((id) => {
    const post = byId.get(id);
    return post == null || post.deleted_at != null ? [] : [post];
  });
  if (input.reply !== undefined) {
    posts = posts.filter((post) =>
      input.reply ? post.in_reply_to_id != null : post.in_reply_to_id == null,
    );
  }
  if (input.renote !== undefined) {
    posts = posts.filter((post) =>
      input.renote ? post.renote_id != null : post.renote_id == null,
    );
  }
  if (input.withFiles !== undefined) {
    const withFiles = await listPostIdsWithFiles(
      c.env.DB,
      posts.map((post) => post.id),
    );
    posts = posts.filter((post) =>
      input.withFiles ? withFiles.has(post.id) : !withFiles.has(post.id),
    );
  }
  return c.json(await renderNotes(c, posts.slice(0, limit), viewer));
}

noteRoutes.post("/notes/search-by-tag", misskeyJson(notesByTagSchema), (c) =>
  notesByTag(c, c.req.valid("json")),
);
noteRoutes.get("/notes/search-by-tag", misskeyQuery(notesByTagSchema), (c) =>
  notesByTag(c, c.req.valid("query")),
);

noteRoutes.post(
  "/notes/mentions",
  misskeyJson(notesMentionsSchema),
  async (c) => {
    const params = await readParams(c);
    const auth = await requireActorSession(c, params);
    if (auth instanceof Response) return auth;
    const input = c.req.valid("json");
    const pagination = parsePagination(params, 10, 100);
    const followingActorIds =
      input.following === true
        ? await listFollowingActors(c.env.DB, auth.actor.id, 5_000)
        : undefined;
    const visibility =
      input.visibility == null ? undefined : parseVisibility(input.visibility);
    if (visibility === "invalid") {
      return misskeyError(c, "INVALID_PARAM", "Invalid visibility.");
    }
    const posts = await listPostsMentioningActor(
      c.env.DB,
      auth.actor.uri ?? "",
      {
        ...pagination,
        followingActorIds,
        visibility,
      },
    );
    return c.json(
      await renderNotes(
        c,
        await filterVisiblePosts(c.env.DB, posts, auth.actor.id),
        auth.actor.id,
      ),
    );
  },
);

noteRoutes.post(
  "/notes/replies",
  misskeyJson(notesChildrenSchema),
  async (c) => {
    const params = await readParams(c);
    const input = c.req.valid("json");
    const viewer = await optionalActorId(c, params);
    const note = await findVisiblePost(c.env.DB, input.noteId, viewer);
    if (note == null) {
      return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
    }
    const posts = await listRepliesToPost(
      c.env.DB,
      note.id,
      parsePagination(params, 10, 100),
    );
    return c.json(
      await renderNotes(
        c,
        await filterVisiblePosts(c.env.DB, posts, viewer),
        viewer,
      ),
    );
  },
);

/** Misskey silently falls back to ❤ when the note restricts reactions. */
function normalizeReaction(
  note: PostRecord,
  reaction: string,
  remote: boolean,
): string {
  const acceptance = note.reaction_acceptance;
  if (acceptance === "likeOnly") return "❤";
  if (acceptance === "likeOnlyForRemote" && remote) return "❤";
  if (acceptance === "nonSensitiveOnly" && note.sensitive === 1) return "❤";
  if (
    acceptance === "nonSensitiveOnlyForLocalLikeOnlyForRemote" &&
    (remote || note.sensitive === 1)
  ) {
    return "❤";
  }
  return reaction;
}

// ------------------------------------------------------------ interactions

noteRoutes.post(
  "/notes/reactions",
  misskeyJson(notesReactionsSchema),
  async (c) => {
    const params = await readParams(c);
    const viewer = await optionalActorId(c, params);
    const input = c.req.valid("json");
    const note = await findVisiblePost(c.env.DB, input.noteId, viewer);
    if (note == null) {
      return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
    }

    const pagination = parsePagination(params, 10, 100);
    const views = await loadNoteReactionViews(c.env.DB, note.id, {
      ...pagination,
      type: input.type ?? null,
    });
    return c.json(views.map((view) => presentReaction(view)));
  },
);

noteRoutes.post(
  "/notes/reactions/create",
  misskeyJson(noteReactionCreateSchema),
  async (c) => {
    const params = await readParams(c);
    const auth = await requireWriteAuth(c, params);
    if (auth instanceof Response) return auth;

    const input = c.req.valid("json");
    const note = await findVisiblePost(c.env.DB, input.noteId, auth.actor.id);
    if (note == null) {
      return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
    }

    const reaction = normalizeReaction(
      note,
      input.reaction,
      auth.actor.domain != null,
    );
    const changed = await setNoteReaction(
      c.env,
      auth.origin,
      auth.user,
      auth.actor,
      note,
      reaction,
      { background: requestBackground(c) },
    );
    if (!changed) {
      return misskeyError(c, "ALREADY_REACTED", "Already reacted.", 400);
    }
    return c.body(null, 204);
  },
);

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

  const cleared = await clearNoteReaction(
    c.env,
    auth.origin,
    auth.user,
    auth.actor,
    note,
    { background: requestBackground(c) },
  );
  if (!cleared) {
    return misskeyError(c, "NOT_REACTED", "You have not reacted.", 400);
  }
  return c.body(null, 204);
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

  const favourite = await favouritePost(
    c.env,
    auth.origin,
    auth.user,
    auth.actor,
    note,
    {
      notify: false,
      background: requestBackground(c),
    },
  );
  if (!favourite.created) {
    return misskeyError(
      c,
      "ALREADY_FAVORITED",
      "The note has already been marked as a favorite.",
      400,
    );
  }
  return c.body(null, 204);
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

  const removed = await unfavouritePost(
    c.env,
    auth.origin,
    auth.user,
    auth.actor,
    note,
    { background: requestBackground(c) },
  );
  if (!removed) {
    return misskeyError(
      c,
      "NOT_FAVORITED",
      "You have not marked that note a favorite.",
      400,
    );
  }
  return c.body(null, 204);
});

noteRoutes.post(
  "/notes/renotes",
  misskeyJson(notesRenotesSchema),
  async (c) => {
    const params = await readParams(c);
    const viewer = await optionalActorId(c, params);
    const input = c.req.valid("json");
    const note = await findVisiblePost(c.env.DB, input.noteId, viewer);
    if (note == null) {
      return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
    }

    const pagination = parsePagination(params, 10, 100);
    const [rows, quotes, original] = await Promise.all([
      listAnnouncesByPost(c.env.DB, note.id, pagination),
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
        .sort((a, b) =>
          pagination.ascending
            ? String(a.id).localeCompare(String(b.id))
            : String(b.id).localeCompare(String(a.id)),
        )
        .slice(0, pagination.limit),
    );
  },
);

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

  await unreblogPost(c.env, auth.origin, auth.user, auth.actor, note, {
    background: requestBackground(c),
  });

  // Misskey's unrenote removes my quote renotes of the same note as well.
  const quotes = await listPostsRenoting(c.env.DB, note.id, { limit: 100 });
  for (const quote of quotes) {
    if (quote.actor_id !== auth.actor.id) continue;
    const deleted = await deleteLocalPost(c.env.DB, quote.id, auth.actor.id);
    if (deleted == null) continue;
    await requestBackground(c)(
      () => sendPostDelete(c.env, auth.origin, auth.user, deleted, auth.actor),
      "quote delete delivery",
    );
  }
  return c.body(null, 204);
});

noteRoutes.post("/notes/polls/vote", misskeyJson(pollVoteSchema), async (c) => {
  const params = await readParams(c);
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;
  const input = c.req.valid("json");
  const note = await findVisiblePost(c.env.DB, input.noteId, auth.actor.id);
  if (note == null) {
    return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
  }
  if (note.poll == null) {
    return misskeyError(c, "NO_POLL", "The note does not attach a poll.", 400);
  }
  if (note.poll.expiresAt != null && note.poll.expiresAt < Date.now()) {
    return misskeyError(
      c,
      "ALREADY_EXPIRED",
      "The poll is already expired.",
      400,
    );
  }
  if (note.poll.choices[input.choice] == null) {
    return misskeyError(c, "INVALID_CHOICE", "Choice ID is invalid.", 400);
  }
  const existing = await loadPollVotes(c.env.DB, [note.id], auth.actor.id).then(
    (map) => map.get(note.id),
  );
  if (
    existing != null &&
    (!note.poll.multiple || existing.voted.has(input.choice))
  ) {
    return misskeyError(c, "ALREADY_VOTED", "You have already voted.", 400);
  }
  await addPollVote(
    c.env.DB,
    note.id,
    auth.actor.id,
    input.choice,
    new Date().toISOString(),
  );
  return c.body(null, 204);
});

// ----------------------------------------------------------------- helpers

function createNoteError(
  c: Context<AppEnv>,
  reason: CreateNoteError,
): Response {
  switch (reason) {
    case "note_not_found":
      return misskeyError(c, "NO_SUCH_NOTE", "No such note.", 404);
    case "invalid_recipient":
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    case "cannot_renote":
      return misskeyError(
        c,
        "CANNOT_RENOTE_DUE_TO_VISIBILITY",
        "You cannot renote this note.",
        400,
      );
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
): Promise<MisskeyNote> {
  const note = await renderNote(c, post, viewerActorId);
  if (note == null) throw new Error(`note ${post.id} has no author`);
  return note;
}
