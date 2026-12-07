import { sql } from "drizzle-orm";
import { Hono } from "hono";

import { orm } from "../db/client.ts";
import { resolveOrigin } from "../lib/origin.ts";
import type { AppEnv } from "../types.ts";

export const healthRoutes = new Hono<AppEnv>();

healthRoutes.get("/health", async (c) => {
  let database = "ok";
  try {
    await orm(c.env.DB).get(sql`select 1 as ok`);
  } catch (error) {
    console.error("health check: database error", error);
    database = "error";
  }
  const ok = database === "ok";
  return c.json(
    {
      ok,
      database,
      origin: resolveOrigin(c.env, c.req.raw),
      time: new Date().toISOString(),
    },
    ok ? 200 : 503,
  );
});
