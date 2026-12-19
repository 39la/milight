import { Hono } from "hono";
import type { Context } from "hono";
import * as v from "valibot";
import {
  mastodonStatusCreateSchema,
  mastodonStatusUpdateSchema,
} from "../../api/mastodon/schemas.ts";
import { validate } from "../../api/validation.ts";

import { mastodonError } from "../../api/mastodon/errors.ts";
import {
  findLivePost,
  listAncestors,
  listDescendantTree,
} from "../../db/tables/posts.ts";
import { findAnnounce, findAnnounceById } from "../../db/tables/announces.ts";
import { listPostActors } from "../../db/read-models/engagement.ts";
import {
  bookmarkPost,
  favouritePost,
  reblogPost,
  unbookmarkPost,
  unfavouritePost,
  unreblogPost,
} from "../../domain/interactions.ts";
import {
  createLocalPost,
  deleteLocalPost,
  editLocalPost,
} from "../../domain/posts.ts";
import { publishNote } from "../../api/streaming.ts";
import { readRequestObject } from "../../lib/http.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import {
  sendPostCreate,
  sendPostDelete,
  sendPostUpdate,
} from "../../ap/outbound.ts";
import { canViewPost, filterVisiblePosts } from "../../domain/visibility.ts";
import type { AppEnv } from "../../types.ts";
import { parseVisibility } from "../../api/mastodon/params.ts";
import {
  optionalViewer,
  presentAccounts,
  presentAnnounceEntry,
  renderStatus,
  renderStatuses,
  requirePost,
  requireUser,
  requireWrite,
  viewerOf,
} from "./shared.ts";

/** `/api/v1/statuses/*`. */
export const statusesRoutes = new Hono<AppEnv>();

const limitSchema = v.pipe(v.string(), v.regex(/^\d+$/), v.transform(Number));

function parseLimit(value: string | undefined, fallback = 20): number {
  const parsed = v.safeParse(limitSchema, value);
  return parsed.success && parsed.output > 0
    ? Math.min(parsed.output, 40)
    : fallback;
}

statusesRoutes.post("/", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireWrite(c, auth.session);
  if (denied != null) return denied;

  // TODO: `media_ids` is ignored; media upload is not implemented.
  const values = await readRequestObject(c);
  const parsedInput = validate(mastodonStatusCreateSchema, values);
  if (!parsedInput.ok) {
    return mastodonError(c, "invalid_request", parsedInput.message, 422);
  }
  const status = parsedInput.value.status ?? "";

  const replyToId = parsedInput.value.in_reply_to_id;
  const parent =
    replyToId == null ? null : await findLivePost(c.env.DB, replyToId);
  if (replyToId != null && parent == null) {
    return mastodonError(c, "not_found", "in_reply_to_id not found", 404);
  }
  if (parent != null && !(await canViewPost(c.env.DB, parent, auth.actor.id))) {
    return mastodonError(c, "not_found", "in_reply_to_id not found", 404);
  }

  const parsedVisibility = parseVisibility(parsedInput.value.visibility);
  if (parsedVisibility === "invalid") {
    return mastodonError(c, "invalid_request", "invalid visibility", 422);
  }

  const created = await createLocalPost(
    c.env.DB,
    auth.user,
    auth.origin,
    {
      content: status,
      // Replies inherit the parent's audience unless the client overrides it.
      // The DB check constraint keeps `visibility` within the union.
      visibility:
        parsedVisibility ??
        (parent?.visibility as
          | "public"
          | "unlisted"
          | "followers"
          | "direct"
          | undefined),
      summary: parsedInput.value.spoiler_text,
      sensitive: parsedInput.value.sensitive ?? false,
      language: parsedInput.value.language,
      inReplyToUri: parent?.uri,
    },
    auth.actor,
  );
  if (!created.ok) {
    return mastodonError(
      c,
      "invalid_request",
      created.reason === "empty_content"
        ? "content is required"
        : "content is too long",
      422,
    );
  }
  const { post } = created;
  await sendPostCreate(c.env, auth.origin, auth.user, post, auth.actor);
  await publishNote(c.env, auth.origin, post, true);

  return c.json(await renderStatus(c, post, viewerOf(auth), auth.origin));
});

statusesRoutes.get("/:id", async (c) => {
  const id = c.req.param("id") ?? "";
  const viewer = await optionalViewer(c);
  const origin = resolveOrigin(c.env, c.req.raw);

  const post = await findLivePost(c.env.DB, id);
  if (post != null) {
    if (!(await canViewPost(c.env.DB, post, viewer.actorId))) {
      return mastodonError(c, "not_found", "status not found", 404);
    }
    const presented = await renderStatus(c, post, viewer, origin);
    if (presented == null)
      return mastodonError(c, "not_found", "status not found", 404);
    return c.json(presented);
  }

  // Boosts are their own status ids; timelines paginate over them.
  const announce = await findAnnounceById(c.env.DB, id);
  const boosted =
    announce == null
      ? null
      : await presentAnnounceEntry(c.env.DB, origin, announce, viewer);
  if (boosted == null)
    return mastodonError(c, "not_found", "status not found", 404);
  return c.json(boosted);
});

statusesRoutes.get("/:id/context", async (c) => {
  const viewer = await optionalViewer(c);
  const post = await requirePost(c, c.req.param("id") ?? "");
  if (post instanceof Response) return post;
  if (!(await canViewPost(c.env.DB, post, viewer.actorId))) {
    return mastodonError(c, "not_found", "status not found", 404);
  }

  const origin = resolveOrigin(c.env, c.req.raw);
  const [ancestors, descendants] = await Promise.all([
    listAncestors(c.env.DB, post),
    listDescendantTree(c.env.DB, post.id),
  ]);
  const [visibleAncestors, visibleDescendants] = await Promise.all([
    filterVisiblePosts(c.env.DB, ancestors, viewer.actorId),
    filterVisiblePosts(c.env.DB, descendants, viewer.actorId),
  ]);
  return c.json({
    ancestors: await renderStatuses(c, visibleAncestors, viewer, origin),
    descendants: await renderStatuses(c, visibleDescendants, viewer, origin),
  });
});

statusesRoutes.get("/:id/reblogged_by", async (c) => {
  const viewer = await optionalViewer(c);
  const post = await requirePost(c, c.req.param("id") ?? "");
  if (post instanceof Response) return post;
  if (!(await canViewPost(c.env.DB, post, viewer.actorId))) {
    return mastodonError(c, "not_found", "status not found", 404);
  }
  const ids = await listPostActors(
    c.env.DB,
    "announce",
    post.id,
    parseLimit(c.req.query("limit")),
  );
  return c.json(
    await presentAccounts(c.env.DB, resolveOrigin(c.env, c.req.raw), ids),
  );
});

statusesRoutes.get("/:id/favourited_by", async (c) => {
  const viewer = await optionalViewer(c);
  const post = await requirePost(c, c.req.param("id") ?? "");
  if (post instanceof Response) return post;
  if (!(await canViewPost(c.env.DB, post, viewer.actorId))) {
    return mastodonError(c, "not_found", "status not found", 404);
  }
  const ids = await listPostActors(
    c.env.DB,
    "favourite",
    post.id,
    parseLimit(c.req.query("limit")),
  );
  return c.json(
    await presentAccounts(c.env.DB, resolveOrigin(c.env, c.req.raw), ids),
  );
});

statusesRoutes.put("/:id", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireWrite(c, auth.session);
  if (denied != null) return denied;

  const post = await requirePost(c, c.req.param("id") ?? "");
  if (post instanceof Response) return post;
  const values = await readRequestObject(c);
  const parsedInput = validate(mastodonStatusUpdateSchema, values);
  if (!parsedInput.ok) {
    return mastodonError(c, "invalid_request", parsedInput.message, 422);
  }
  const edited = await editLocalPost(c.env.DB, post.id, auth.actor.id, {
    content: parsedInput.value.status ?? post.content_source ?? "",
    // Absent fields keep their current value; present-but-empty clears them.
    summary:
      "spoiler_text" in values
        ? (parsedInput.value.spoiler_text ?? "")
        : undefined,
    sensitive: "sensitive" in values ? parsedInput.value.sensitive : undefined,
  });
  if (!edited.ok) {
    if (edited.reason === "not_found") {
      return mastodonError(c, "not_found", "status not found", 404);
    }
    return mastodonError(
      c,
      "invalid_request",
      edited.reason === "empty_content"
        ? "content is required"
        : "content is too long",
      422,
    );
  }
  await sendPostUpdate(c.env, auth.origin, auth.user, edited.post, auth.actor);
  return c.json(
    await renderStatus(c, edited.post, viewerOf(auth), auth.origin),
  );
});

statusesRoutes.delete("/:id", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireWrite(c, auth.session);
  if (denied != null) return denied;

  const post = await requirePost(c, c.req.param("id") ?? "");
  if (post instanceof Response) return post;
  const presented = await renderStatus(c, post, viewerOf(auth), auth.origin);
  const deleted = await deleteLocalPost(c.env.DB, post.id, auth.actor.id);
  if (deleted == null) {
    return mastodonError(c, "not_found", "status not found", 404);
  }
  await sendPostDelete(c.env, auth.origin, auth.user, deleted, auth.actor);
  return c.json(presented);
});

type Reaction =
  | "favourite"
  | "unfavourite"
  | "reblog"
  | "unreblog"
  | "bookmark"
  | "unbookmark";

async function react(c: Context<AppEnv>, action: Reaction): Promise<Response> {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireWrite(c, auth.session);
  if (denied != null) return denied;

  const post = await requirePost(c, c.req.param("id") ?? "");
  if (post instanceof Response) return post;
  if (!(await canViewPost(c.env.DB, post, auth.actor.id))) {
    return mastodonError(c, "not_found", "status not found", 404);
  }

  switch (action) {
    case "favourite":
      await favouritePost(c.env, auth.origin, auth.user, auth.actor, post);
      break;
    case "unfavourite":
      await unfavouritePost(c.env, auth.origin, auth.user, auth.actor, post);
      break;
    case "reblog": {
      const reblogged = await reblogPost(
        c.env,
        auth.origin,
        auth.user,
        auth.actor,
        post,
      );
      if (reblogged == null) {
        return mastodonError(
          c,
          "invalid_request",
          "This status cannot be reblogged",
          422,
        );
      }
      // Mastodon returns the boost wrapper, not the original status.
      const announce = await findAnnounce(c.env.DB, auth.actor.id, post.id);
      const presented =
        announce == null
          ? null
          : await presentAnnounceEntry(
              c.env.DB,
              auth.origin,
              announce,
              viewerOf(auth),
            );
      if (presented != null) return c.json(presented);
      break;
    }
    case "unreblog":
      await unreblogPost(c.env, auth.origin, auth.user, auth.actor, post);
      break;
    case "bookmark":
      await bookmarkPost(c.env, auth.user, post.id);
      break;
    case "unbookmark":
      await unbookmarkPost(c.env, auth.user, post.id);
      break;
  }

  return c.json(await renderStatus(c, post, viewerOf(auth), auth.origin));
}

statusesRoutes.post("/:id/favourite", async (c) => react(c, "favourite"));
statusesRoutes.post("/:id/unfavourite", async (c) => react(c, "unfavourite"));
statusesRoutes.post("/:id/reblog", async (c) => react(c, "reblog"));
statusesRoutes.post("/:id/unreblog", async (c) => react(c, "unreblog"));
statusesRoutes.post("/:id/bookmark", async (c) => react(c, "bookmark"));
statusesRoutes.post("/:id/unbookmark", async (c) => react(c, "unbookmark"));
