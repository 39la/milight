import { Hono } from "hono";

import { readParams } from "../../api/misskey/params.ts";
import { achievementClaimSchema } from "../../api/misskey/schemas.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import { claimAchievement } from "../../db/tables/achievements.ts";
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

achievementRoutes.post(
  "/i/claim-achievement",
  misskeyJson(achievementClaimSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;

    const input = c.req.valid("json");

    await claimAchievement(c.env.DB, session.user.id, input.name);
    return c.body(null, 204);
  },
);
