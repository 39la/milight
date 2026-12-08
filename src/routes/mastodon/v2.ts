import { Hono } from "hono";

import { mastodonNotFound } from "../../api/mastodon/errors.ts";
import { serializeInstanceV2 } from "../../api/mastodon/instance.ts";
import { loadInstanceStatsCached } from "../../db/read-models/instance-stats.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";

/** `/api/v2`: instance metadata. Search is not implemented yet. */
export const mastodonV2Routes = new Hono<AppEnv>();

mastodonV2Routes.get("/instance", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const stats = await loadInstanceStatsCached(c.env.DB);
  const { users, localNotes: localPosts, domains } = stats;
  return c.json(
    serializeInstanceV2(c.env, origin, {
      users,
      posts: localPosts,
      domains,
    }),
  );
});

mastodonV2Routes.all("*", mastodonNotFound);
