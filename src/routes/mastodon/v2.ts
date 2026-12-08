import { Hono } from "hono";

import { mastodonNotFound } from "../../api/mastodon/errors.ts";
import { serializeInstanceV2 } from "../../api/mastodon/instance.ts";
import { countKnownDomains } from "../../db/tables/actors.ts";
import { countLocalPosts } from "../../db/tables/posts.ts";
import { countUsers } from "../../db/tables/users.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";

/** `/api/v2`: instance metadata. Search is not implemented yet. */
export const mastodonV2Routes = new Hono<AppEnv>();

mastodonV2Routes.get("/instance", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const [users, localPosts, domains] = await Promise.all([
    countUsers(c.env.DB),
    countLocalPosts(c.env.DB),
    countKnownDomains(c.env.DB),
  ]);
  return c.json(
    serializeInstanceV2(c.env, origin, {
      users,
      posts: localPosts,
      domains,
    }),
  );
});

mastodonV2Routes.all("*", mastodonNotFound);
