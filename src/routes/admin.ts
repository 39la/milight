import { Hono } from "hono";

import type { AppEnv } from "../types.ts";

/**
 * `/admin/*` is reserved for an operator API that does not exist yet.
 *
 * The namespace stays JSON so that a stale or mistyped admin path never falls
 * through to the HTML or ActivityPub routes. Endpoints are added here only
 * when the operator surface is designed as a whole.
 */
export const adminRoutes = new Hono<AppEnv>();

adminRoutes.all("/admin", (c) => c.json({ error: "not_found" }, 404));
adminRoutes.all("/admin/*", (c) => c.json({ error: "not_found" }, 404));
