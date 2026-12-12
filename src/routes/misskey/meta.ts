import { Hono } from "hono";

import {
  serializeMeta,
  serializeMisskeyStats,
} from "../../api/misskey/meta.ts";
import { MISSKEY_ENDPOINTS } from "../../api/misskey/endpoints.ts";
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

metaRoutes.post("/endpoints", (c) => {
  return c.json([...MISSKEY_ENDPOINTS]);
});

/**
 * Machine statistics are not exposed by Workers. This mirrors upstream's
 * response when `enableServerMachineStats` is disabled.
 */
const SERVER_INFO = {
  machine: "?",
  cpu: { model: "?", cores: 0 },
  mem: { total: 0 },
  fs: { total: 0, used: 0 },
};

metaRoutes.post("/server-info", (c) => c.json(SERVER_INFO));
metaRoutes.get("/server-info", (c) => c.json(SERVER_INFO));
