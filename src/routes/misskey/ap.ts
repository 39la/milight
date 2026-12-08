import { Hono } from "hono";

import { loadMisskeyCounts } from "../../domain/accounts.ts";
import { misskeyError } from "../../api/misskey/errors.ts";
import { readParams } from "../../api/misskey/params.ts";
import { presentApObject } from "../../api/misskey/present.ts";
import { serializeUser } from "../../api/misskey/serializers.ts";
import { findActorByUri, findActorById } from "../../db/actors.ts";
import { findPostByUri } from "../../db/posts.ts";
import { apUriSchema } from "../../api/misskey/schemas.ts";
import { validate } from "../../api/validation.ts";
import type { AppEnv } from "../../types.ts";
import { optionalActorId, renderNote } from "./shared.ts";

/** ActivityPub object lookup (`ap/get`, `ap/show`). */
export const apRoutes = new Hono<AppEnv>();

async function resolveUri(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const parsed = validate(apUriSchema, params);
  if (!parsed.ok) {
    return {
      error: misskeyError(c, "INVALID_PARAM", parsed.message),
    } as const;
  }
  return { uri: parsed.value.uri } as const;
}

apRoutes.post("/ap/get", async (c) => {
  const resolved = await resolveUri(c);
  if ("error" in resolved) return resolved.error;

  const post = await findPostByUri(c.env.DB, resolved.uri);
  if (post != null && post.deleted_at == null) {
    const viewer = await optionalActorId(c, await readParams(c));
    const note = await renderNote(c, post, viewer);
    return c.json(presentApObject("Note", note));
  }

  const actor = await findActorByUri(c.env.DB, resolved.uri);
  if (actor != null) {
    return c.json({
      type: "User",
      object: serializeUser(actor, await loadMisskeyCounts(c.env.DB, actor.id)),
    });
  }

  return misskeyError(c, "NO_SUCH_NOTE", "No such object.", 404);
});

apRoutes.post("/ap/show", async (c) => {
  const resolved = await resolveUri(c);
  if ("error" in resolved) return resolved.error;

  const post = await findPostByUri(c.env.DB, resolved.uri);
  if (post != null && post.deleted_at == null) {
    const note = await renderNote(c, post, null);
    return c.json(presentApObject("Note", note));
  }

  const actor = await findActorByUri(c.env.DB, resolved.uri);
  if (actor != null) {
    return c.json({
      type: "User",
      object: serializeUser(actor, await loadMisskeyCounts(c.env.DB, actor.id)),
    });
  }

  // A bare id is also accepted by clients that already resolved the object.
  const byId = await findActorById(c.env.DB, resolved.uri);
  if (byId != null) {
    return c.json({
      type: "User",
      object: serializeUser(byId, await loadMisskeyCounts(c.env.DB, byId.id)),
    });
  }

  return misskeyError(c, "NO_SUCH_NOTE", "No such object.", 404);
});
