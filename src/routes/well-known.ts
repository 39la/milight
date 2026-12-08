import { Hono } from "hono";

import { countLocalPosts } from "../db/tables/posts.ts";
import { countUsers } from "../db/tables/users.ts";
import { resolveOrigin } from "../lib/origin.ts";
import type { AppEnv } from "../types.ts";

export const wellKnownRoutes = new Hono<AppEnv>();

wellKnownRoutes.get("/.well-known/host-meta", (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<XRD xmlns="http://docs.oasis-open.org/ns/xri/xrd-1.0">
  <Link rel="lrdd" template="${origin}/.well-known/webfinger?resource={uri}"/>
</XRD>
`;
  return c.body(body, 200, {
    "Content-Type": "application/xrd+xml; charset=utf-8",
    "Cache-Control": "public, max-age=3600",
  });
});

// Fedify only implements NodeInfo 2.1, so advertise both 2.0 and 2.1 and
// serve a 2.0 document for clients that still request it directly.
wellKnownRoutes.get("/.well-known/nodeinfo", (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  return c.body(
    JSON.stringify({
      links: [
        {
          rel: "http://nodeinfo.diaspora.software/ns/schema/2.0",
          href: `${origin}/nodeinfo/2.0`,
        },
        {
          rel: "http://nodeinfo.diaspora.software/ns/schema/2.1",
          href: `${origin}/nodeinfo/2.1`,
        },
      ],
    }),
    200,
    {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  );
});

wellKnownRoutes.get("/nodeinfo/2.0", async (c) => {
  const total = await countUsers(c.env.DB);
  const localPosts = await countLocalPosts(c.env.DB);
  return c.body(
    JSON.stringify({
      version: "2.0",
      software: {
        name: "fedifaas",
        version: c.env.SOFTWARE_VERSION ?? "0.1.0",
      },
      protocols: ["activitypub"],
      services: { inbound: [], outbound: [] },
      openRegistrations: c.env.OPEN_REGISTRATIONS === "true",
      usage: { users: { total }, localPosts, localComments: 0 },
      metadata: { nodeName: c.env.INSTANCE_NAME ?? "FediFaaS" },
    }),
    200,
    {
      "Content-Type":
        'application/json; profile="http://nodeinfo.diaspora.software/ns/schema/2.0#"',
      "Cache-Control": "public, max-age=300",
    },
  );
});
