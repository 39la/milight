import { Hono } from "hono";

import { findUserByUsername } from "../db/users.ts";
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
  const accept = c.req.header("accept") ?? "";
  const wantsHtml =
    accept.includes("text/html") &&
    !accept.includes("application/activity+json") &&
    !accept.includes("application/ld+json");
  if (!wantsHtml) return await next();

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
