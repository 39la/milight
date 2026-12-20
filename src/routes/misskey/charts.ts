import { Hono } from "hono";

import { userChartSchema } from "../../api/misskey/schemas.ts";
import { misskeyJson, misskeyQuery } from "../../api/misskey/validator.ts";
import {
  loadUserFollowingChartCached,
  loadUserNoteChartCached,
} from "../../db/read-models/charts.ts";
import type { AppEnv } from "../../types.ts";

/**
 * Profile activity charts. Only the daily span is implemented; `span=hour`
 * currently returns the same daily series. `charts/user/pv` and
 * `charts/user/drive` stay unimplemented because page views and drive usage
 * are not tracked.
 */
export const chartRoutes = new Hono<AppEnv>();

type UserChartInput = import("valibot").InferOutput<typeof userChartSchema>;

async function userNotes(
  c: import("hono").Context<AppEnv>,
  input: UserChartInput,
) {
  return c.json({
    diffs: await loadUserNoteChartCached(
      c.env.DB,
      input.userId,
      input.limit ?? 50,
    ),
  });
}

async function userFollowing(
  c: import("hono").Context<AppEnv>,
  input: UserChartInput,
) {
  return c.json(
    await loadUserFollowingChartCached(
      c.env.DB,
      input.userId,
      input.limit ?? 50,
    ),
  );
}

chartRoutes.post("/charts/user/notes", misskeyJson(userChartSchema), (c) =>
  userNotes(c, c.req.valid("json")),
);
chartRoutes.get("/charts/user/notes", misskeyQuery(userChartSchema), (c) =>
  userNotes(c, c.req.valid("query")),
);
chartRoutes.post("/charts/user/following", misskeyJson(userChartSchema), (c) =>
  userFollowing(c, c.req.valid("json")),
);
chartRoutes.get("/charts/user/following", misskeyQuery(userChartSchema), (c) =>
  userFollowing(c, c.req.valid("query")),
);
