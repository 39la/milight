import { Hono } from "hono";

import { numberValue, stringValue } from "../../lib/http.ts";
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

function chartArgs(params: Record<string, unknown>) {
  const userId = stringValue(params, "userId");
  const limit = Math.min(Math.max(numberValue(params, "limit") ?? 50, 1), 500);
  // TODO: honour span=hour by bucketing posts/follows hourly.
  return { userId, days: limit };
}

async function userNotes(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const { userId, days } = chartArgs(params);
  if (userId == null) return c.json({ diffs: null });
  return c.json({ diffs: await loadUserNoteChart(c.env.DB, userId, days) });
}

async function userFollowing(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const { userId, days } = chartArgs(params);
  if (userId == null) return c.json(null);
  return c.json(await loadUserFollowingChart(c.env.DB, userId, days));
}

chartRoutes.post("/charts/user/notes", userNotes);
chartRoutes.get("/charts/user/notes", userNotes);
chartRoutes.post("/charts/user/following", userFollowing);
chartRoutes.get("/charts/user/following", userFollowing);
