import { Hono } from "hono";
import { federation as fedifyMiddleware } from "@fedify/hono";

import type { Env } from "../env.ts";
import type { AppEnv } from "../types.ts";

/**
 * ActivityPub surface: WebFinger, actor documents, collections, inboxes,
 * NodeInfo 2.1, and everything else Fedify dispatches.
 *
 * This is the terminal route in `routes/index.ts`. Every first-party route
 * must be registered before it; anything that reaches this sub-app is handed
 * to Fedify.
 */
export const activityPubRoutes = new Hono<AppEnv>();

activityPubRoutes.use("*", async (c, next) => {
  // Load Fedify lazily. Besides keeping non-federation requests cheap, this
  // keeps the route tree importable in the Cloudflare Vitest environment,
  // where importing `@fedify/fedify` at module scope exits the worker.
  const { buildFullFederation } = await import("../ap/federation.ts");
  const fedi = await buildFullFederation(c.env, c.req.raw);
  return await fedifyMiddleware<Env, typeof c>(fedi, (ctx) => ctx.env)(c, next);
});
