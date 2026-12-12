import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { bodyLimit } from "hono/body-limit";
import { cache } from "hono/cache";
import { cors } from "hono/cors";
import { csrf } from "hono/csrf";
import { etag } from "hono/etag";
import { requestId } from "hono/request-id";
import { NONCE, secureHeaders } from "hono/secure-headers";
import type { Context } from "hono";
import type { MiddlewareHandler } from "hono";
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
  app.use(
    "*",
    requestId({
      generator: (c) => c.req.header("cf-ray") ?? crypto.randomUUID(),
    }),
  );

  // Global headers, but without CORP: this Worker deliberately serves
  // cross-origin API clients. Browser-only pages get a stricter policy below.
  // A 101 Switching Protocols response has immutable headers, so skip the
  // header-rewriting middleware for WebSocket upgrades.
  const globalSecurity = secureHeaders({
    crossOriginResourcePolicy: false,
    overwrite: false,
  });
  app.use("*", async (c, next) => {
    if (c.req.raw.headers.get("upgrade")?.toLowerCase() === "websocket") {
      await next();
      return;
    }
    await globalSecurity(c, next);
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

  // Hono's etag builds a fresh 304 response, so CORS headers set before the
  // handler are lost. Re-apply them only for conditional hits.
  const corsAfterEtag: MiddlewareHandler<AppEnv> = async (c, next) => {
    await next();
    if (c.res.status === 304 && c.req.header("origin") != null) {
      c.header("Access-Control-Allow-Origin", "*");
      c.header("Access-Control-Expose-Headers", "X-Request-Id");
    }
  };
  app.use("/api/*", corsAfterEtag);

  // Authenticated API responses must never be reused by a shared cache.
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "private, max-age=0, must-revalidate");
    c.header("Vary", "Authorization");
  });

  app.use("/.well-known/*", corsAfterEtag);
  app.use("/nodeinfo/*", corsAfterEtag);

  // Browser-facing passkey/consent pages. Scripts carry a CSP nonce from
  // `NONCE`; API responses never receive this policy.
  const browserSecurity = secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      baseUri: ["'none'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
      scriptSrc: ["'self'", NONCE],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:"],
      connectSrc: ["'self'"],
    },
    xFrameOptions: "DENY",
    crossOriginEmbedderPolicy: false,
  });
  for (const path of [
    "/login",
    "/login/*",
    "/miauth",
    "/miauth/*",
    "/oauth/authorize",
  ]) {
    app.use(path, browserSecurity);
  }

  // Revalidate GET responses after the outer CORS/security middleware so a
  // 304 still carries those headers.
  app.use("*", etag());

  // Public metadata is safe to cache at the edge. WebFinger changes when a
  // profile does, so it gets a shorter TTL than NodeInfo.
  app.use(
    "/.well-known/*",
    cache({
      cacheName: "milight-well-known",
      cacheControl: "max-age=60",
      wait: true,
    }),
  );
  app.use(
    "/nodeinfo/*",
    cache({
      cacheName: "milight-nodeinfo",
      cacheControl: "max-age=300",
      wait: true,
    }),
  );

  // Drive uploads are capped at 10 MB; 12 MB leaves room for multipart
  // framing. Cloudflare rejects much larger bodies before they reach us.
  app.use(
    "/api/*",
    bodyLimit({
      maxSize: 12 * 1024 * 1024,
      onError: (c) =>
        errorResponse(c, {
          status: 413,
          code: "PAYLOAD_TOO_LARGE",
          message: "request body too large",
        }),
    }),
  );

  // Cookie-session browser forms only. JSON API requests are intentionally
  // excluded: Hono's CSRF middleware ignores JSON, and `/api/*` is a CORS API
  // with token auth rather than ambient cookies.
  app.use("/login/*", csrf());
  app.use("/miauth/*", csrf());
  app.use("/oauth/authorize", csrf());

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

/** Default export so `hono routes` / `hono benchmark` can load the app. */
export default app;
