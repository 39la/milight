import { Hono } from "hono";

import { loadMisskeyCounts } from "../../domain/accounts.ts";
import { misskeyError } from "../../api/misskey/errors.ts";
import { readParams } from "../../api/misskey/params.ts";
import { presentApObject } from "../../api/misskey/present.ts";
import { serializeUser } from "../../api/misskey/serializers.ts";
import { findActorByUri, findActorById } from "../../db/tables/actors.ts";
import { findPostByUri } from "../../db/tables/posts.ts";
import { apUriSchema } from "../../api/misskey/schemas.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import type { AppEnv } from "../../types.ts";
import { optionalActorId, renderNote } from "./shared.ts";

/** ActivityPub object lookup (`ap/get`, `ap/show`). */
export const apRoutes = new Hono<AppEnv>();

apRoutes.post("/ap/get", misskeyJson(apUriSchema), async (c) => {
  const uri = c.req.valid("json").uri;
  const post = await findPostByUri(c.env.DB, uri);
  if (post != null && post.deleted_at == null) {
    const viewer = await optionalActorId(c, await readParams(c));
    const note = await renderNote(c, post, viewer);
    return c.json(presentApObject("Note", note));
  }

  const actor = await findActorByUri(c.env.DB, uri);
  if (actor != null) {
    return c.json({
      type: "User",
      object: serializeUser(actor, await loadMisskeyCounts(c.env.DB, actor.id)),
    });
  }

  return misskeyError(c, "NO_SUCH_NOTE", "No such object.", 404);
});

apRoutes.post("/ap/show", misskeyJson(apUriSchema), async (c) => {
  const uri = c.req.valid("json").uri;
  const post = await findPostByUri(c.env.DB, uri);
  if (post != null && post.deleted_at == null) {
    const note = await renderNote(c, post, null);
    return c.json(presentApObject("Note", note));
  }

  const actor = await findActorByUri(c.env.DB, uri);
  if (actor != null) {
    return c.json({
      type: "User",
      object: serializeUser(actor, await loadMisskeyCounts(c.env.DB, actor.id)),
    });
  }

  // A bare id is also accepted by clients that already resolved the object.
  const byId = await findActorById(c.env.DB, uri);
  if (byId != null) {
    return c.json({
      type: "User",
      object: serializeUser(byId, await loadMisskeyCounts(c.env.DB, byId.id)),
    });
  }

  return misskeyError(c, "NO_SUCH_NOTE", "No such object.", 404);
});
