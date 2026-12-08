import { Hono } from "hono";

import { serializeInstanceV1 } from "../../api/mastodon/instance.ts";
import { countKnownDomains } from "../../db/tables/actors.ts";
import { countLocalPosts } from "../../db/tables/posts.ts";
import { countUsers } from "../../db/tables/users.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";

/** `/api/v1/instance`. */
export const instanceRoutes = new Hono<AppEnv>();

async function loadInstanceStats(db: D1Database) {
  const [users, posts, domains] = await Promise.all([
    countUsers(db),
    countLocalPosts(db),
    countKnownDomains(db),
  ]);
  return { users, posts, domains };
}

instanceRoutes.get("/", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const stats = await loadInstanceStats(c.env.DB);
  return c.json(serializeInstanceV1(c.env, origin, stats));
});
