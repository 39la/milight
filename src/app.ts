import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { cors } from "hono/cors";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import {
  describeError,
  errorBody,
  errorNamespaceForPath,
  notFoundDescription,
  type ErrorDescription,
} from "./lib/errors.ts";
import { createRoutes } from "./routes/index.ts";
import type { App, AppEnv } from "./types.ts";

/** Stable id for logs and `X-Request-Id`; Cloudflare sets `cf-ray` in edge. */
function requestIdOf(c: Context<AppEnv>): string {
  return c.get("requestId") ?? crypto.randomUUID();
}

function errorResponse(c: Context<AppEnv>, description: ErrorDescription) {
  const requestId = requestIdOf(c);
  return c.json(
    errorBody(errorNamespaceForPath(c.req.path), description, requestId),
    description.status as ContentfulStatusCode,
    { "X-Request-Id": requestId },
  );
}

/**
 * Creates the Hono application. Kept as a factory so tests can build an
 * isolated app; the Worker entrypoint uses the shared instance below.
 */
export function createApp(): App {
  const app = new Hono<AppEnv>();

  // Tag every request once so error handlers and Misskey responses share the
  // same id. `cf-ray` is already unique per request at the edge.
  app.use("*", async (c, next) => {
    const requestId = c.req.header("cf-ray") ?? crypto.randomUUID();
    c.set("requestId", requestId);
    await next();
    try {
      // Mutating the finished response is fine for Responses Hono builds.
      // Guard anyway: a proxied or externally created Response may have
      // immutable headers, and a failed tag must not turn into a 500.
      c.res.headers.set("X-Request-Id", requestId);
    } catch {
      // The id is still in the Misskey body and in server-error logs.
    }
  });

  // Fediverse clients run on their own origin and call the instance directly
  // (Elk from elk.zone, Misskey clients from wherever they are hosted). They
  // authenticate with an `Authorization` header, never cookies, so a wildcard
  // origin exposes nothing a public API does not already expose. The consent
  // pages under `/oauth` and `/miauth` are same-origin and stay untouched.
  const clientCors = cors({
    origin: "*",
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type", "Accept"],
    exposeHeaders: ["X-Request-Id"],
    maxAge: 600,
  });
  app.use("/api/*", clientCors);
  app.use("/.well-known/*", clientCors);
  app.use("/nodeinfo/*", clientCors);

  app.route("/", createRoutes());

  // Reached only for paths that no route or catch-all claims. Keep the
  // namespace envelope so API clients never parse a stray HTML or plain-text
  // body.
  app.notFound((c) =>
    errorResponse(c, notFoundDescription(errorNamespaceForPath(c.req.path))),
  );

  // Safety net for thrown errors. Without this, Hono answers an unexpected
  // exception with a plain-text 500, which Mastodon and Misskey clients
  // cannot parse.
  app.onError((error, c) => {
    const description: ErrorDescription =
      error instanceof HTTPException
        ? {
            status: error.status,
            code: error.status >= 500 ? "internal_error" : "request_failed",
            message:
              error.status >= 500
                ? "internal server error"
                : error.message || "request failed",
          }
        : describeError(error);

    if (description.status >= 500) {
      console.error("request failed", {
        requestId: requestIdOf(c),
        method: c.req.method,
        path: c.req.path,
        status: description.status,
        error,
      });
    }

    return errorResponse(c, description);
  });

  return app;
}

export const app = createApp();
