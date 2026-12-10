import { Hono } from "hono";

import { loadMisskeyCounts } from "../../domain/accounts.ts";
import { misskeyError } from "../../api/misskey/errors.ts";
import { readParams } from "../../api/misskey/params.ts";
import { presentApObject } from "../../api/misskey/present.ts";
import { serializeUser } from "../../api/misskey/serializers.ts";
import {
  findActorById,
  findActorByUri,
  type ActorRecord,
} from "../../db/tables/actors.ts";
import { findPostByUri } from "../../db/tables/posts.ts";
import { loadActorEmojis } from "../../domain/views.ts";
import { canViewPost } from "../../domain/visibility.ts";
import { apUriSchema } from "../../api/misskey/schemas.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import { ensureLocalActor } from "../../domain/actors.ts";
import { authenticateMisskey } from "../../lib/token-auth.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import { renderNote } from "./shared.ts";

/** ActivityPub object lookup (`ap/get`, `ap/show`). */
export const apRoutes = new Hono<AppEnv>();

async function presentActor(
  c: import("hono").Context<AppEnv>,
  actor: ActorRecord,
) {
  return c.json({
    type: "User",
    object: serializeUser(
      actor,
      await loadMisskeyCounts(c.env.DB, actor.id),
      null,
      await loadActorEmojis(c.env.DB, actor),
    ),
  });
}

/**
 * Resolves a local object first, then falls back to Federation.
 *
 * `ap/get` and `ap/show` share the response envelope; upstream splits them
 * (admin raw object vs. user lookup), but both are lookups here.
 */
async function lookupObject(
  c: import("hono").Context<AppEnv>,
  uri: string,
  viewerActorId: string,
) {
  // Local notes must pass the same visibility check as the REST API (S-03).
  const post = await findPostByUri(c.env.DB, uri);
  if (post != null) {
    if (
      post.deleted_at != null ||
      !(await canViewPost(c.env.DB, post, viewerActorId))
    ) {
      return misskeyError(c, "NO_SUCH_OBJECT", "No such object.", 404);
    }
    return c.json(
      presentApObject("Note", await renderNote(c, post, viewerActorId)),
    );
  }

  const actor =
    (await findActorByUri(c.env.DB, uri)) ??
    (await findActorById(c.env.DB, uri));
  if (actor != null) return await presentActor(c, actor);

  const origin = resolveOrigin(c.env, c.req.raw);
  const { resolveRemote } = await import("../../ap/resolve.ts");
  const remote = await resolveRemote(c.env, origin, uri);
  if (remote?.type === "note") {
    // A fetched Note cannot be checked against a remote followers collection
    // on demand, so only public-ish notes are exposed through the API.
    if (
      remote.post.visibility !== "public" &&
      remote.post.visibility !== "unlisted"
    ) {
      return misskeyError(c, "NO_SUCH_OBJECT", "No such object.", 404);
    }
    return c.json(
      presentApObject("Note", await renderNote(c, remote.post, viewerActorId)),
    );
  }
  if (remote?.type === "actor") return await presentActor(c, remote.actor);

  return misskeyError(c, "NO_SUCH_OBJECT", "No such object.", 404);
}

async function handleLookup(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const session = await authenticateMisskey(c, params);
  if (session == null) {
    return misskeyError(
      c,
      "AUTHENTICATION_REQUIRED",
      "Authentication required.",
      401,
    );
  }

  const uri = params.uri;
  if (typeof uri !== "string" || uri === "") {
    return misskeyError(c, "INVALID_PARAM", "uri is required.");
  }

  const actor =
    session.actor ??
    (await ensureLocalActor(
      c.env.DB,
      session.user,
      resolveOrigin(c.env, c.req.raw),
    ));
  return await lookupObject(c, uri, actor.id);
}

apRoutes.post("/ap/get", misskeyJson(apUriSchema), handleLookup);
apRoutes.post("/ap/show", misskeyJson(apUriSchema), handleLookup);
