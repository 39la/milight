import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { readParams } from "../../api/misskey/params.ts";
import { claimAchievement } from "../../db/achievements.ts";
import { stringValue } from "../../lib/http.ts";
import type { AppEnv } from "../../types.ts";
import { requireAuth, requireWriteScope } from "./shared.ts";

/**
 * Achievement claims from the official client.
 *
 * The client evaluates achievement conditions locally and posts the name it
 * unlocked. Unknown names are accepted because the client's catalogue evolves
 * independently; the claim is only stored and echoed back through `/api/i`.
 */
export const achievementRoutes = new Hono<AppEnv>();

achievementRoutes.post("/i/claim-achievement", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;

  const name = stringValue(params, "name");
  if (name == null || name.length > 100) {
    return misskeyError(c, "INVALID_PARAM", "name is required.");
  }

  await claimAchievement(c.env.DB, session.user.id, name);
  return c.body(null, 204);
});
