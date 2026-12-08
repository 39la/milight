import { Hono } from "hono";

import { serializeInstanceV1 } from "../../api/mastodon/instance.ts";
import { loadInstanceStatsCached } from "../../db/read-models/instance-stats.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";

/** `/api/v1/instance`. */
export const instanceRoutes = new Hono<AppEnv>();

async function loadMastodonStats(db: D1Database) {
  const stats = await loadInstanceStatsCached(db);
  return {
    users: stats.users,
    posts: stats.localNotes,
    domains: stats.domains,
  };
}

instanceRoutes.get("/", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const stats = await loadMastodonStats(c.env.DB);
  return c.json(serializeInstanceV1(c.env, origin, stats));
});
