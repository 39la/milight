import { Hono } from "hono";
import { accepts } from "hono/accepts";

import { findUserByUsername } from "../db/tables/users.ts";
import { resolveOrigin } from "../lib/origin.ts";
import type { AppEnv } from "../types.ts";
import { renderHome } from "../ui/home.ts";
import { renderProfile } from "../ui/profile.ts";

export const webRoutes = new Hono<AppEnv>();

webRoutes.get("/", (c) => {
  const name = c.env.INSTANCE_NAME ?? "FediFaaS";
  return renderHome(c, name);
});

// HTML profile. Non-HTML requests call `next()` so Fedify can serve the
// ActivityPub actor document at the same URL.
webRoutes.get("/users/:username", async (c, next) => {
  const accepted = accepts(c, {
    header: "Accept",
    // Match text/html for browsers; activity+json/ld+json fall through to
    // Fedify. A missing or wildcard Accept stays AP, as before.
    supports: ["application/activity+json", "application/ld+json", "text/html"],
    default: "application/activity+json",
  });
  if (accepted !== "text/html") return await next();

  const user = await findUserByUsername(c.env.DB, c.req.param("username"));
  if (user == null) return c.notFound();

  const origin = resolveOrigin(c.env, c.req.raw);
  return renderProfile(c, origin, user);
});

webRoutes.get("/:handle{@[a-z0-9_]+}", async (c) => {
  const handle = c.req.param("handle") ?? "";
  const username = handle.replace(/^@/, "");
  const user = await findUserByUsername(c.env.DB, username);
  if (user == null) return c.notFound();

  const origin = resolveOrigin(c.env, c.req.raw);
  return renderProfile(c, origin, user);
});
