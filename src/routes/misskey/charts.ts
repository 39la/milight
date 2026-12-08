import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { userChartSchema } from "../../api/misskey/schemas.ts";
import { validate } from "../../api/validation.ts";
import { readParams } from "../../api/misskey/params.ts";
import { loadUserFollowingChart, loadUserNoteChart } from "../../db/charts.ts";
import type { AppEnv } from "../../types.ts";

/**
 * Profile activity charts. Only the daily span is implemented; `span=hour`
 * currently returns the same daily series. `charts/user/pv` and
 * `charts/user/drive` stay unimplemented because page views and drive usage
 * are not tracked.
 */
export const chartRoutes = new Hono<AppEnv>();

async function userNotes(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const parsed = validate(userChartSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  return c.json({
    diffs: await loadUserNoteChart(
      c.env.DB,
      parsed.value.userId,
      parsed.value.limit ?? 50,
    ),
  });
}

async function userFollowing(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const parsed = validate(userChartSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  return c.json(
    await loadUserFollowingChart(
      c.env.DB,
      parsed.value.userId,
      parsed.value.limit ?? 50,
    ),
  );
}

chartRoutes.post("/charts/user/notes", userNotes);
chartRoutes.get("/charts/user/notes", userNotes);
chartRoutes.post("/charts/user/following", userFollowing);
chartRoutes.get("/charts/user/following", userFollowing);
