import { Hono } from "hono";

import {
  serializeMeta,
  serializeMisskeyStats,
} from "../../api/misskey/meta.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import { loadStats } from "./shared.ts";

/** Instance metadata and liveness. */
export const metaRoutes = new Hono<AppEnv>();

metaRoutes.post("/meta", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  return c.json(serializeMeta(c.env, origin, await loadStats(c.env.DB)));
});

metaRoutes.get("/meta", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  return c.json(serializeMeta(c.env, origin, await loadStats(c.env.DB)));
});

metaRoutes.post("/stats", async (c) => {
  return c.json(serializeMisskeyStats(await loadStats(c.env.DB)));
});

metaRoutes.post("/ping", (c) => {
  return c.json({ pong: Date.now() });
});
