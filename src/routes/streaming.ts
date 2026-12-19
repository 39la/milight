import { Hono } from "hono";
import type { Context } from "hono";

import { mastodonError } from "../api/mastodon/errors.ts";
import { mastodonStreamSchema } from "../api/mastodon/schemas.ts";
import { misskeyError } from "../api/misskey/errors.ts";
import { validate } from "../api/validation.ts";
import { ensureLocalActor } from "../domain/actors.ts";
import {
  createStreamingTicket,
  type StreamingKind,
} from "../lib/stream-ticket.ts";
import { authenticateToken, authorizationBearer } from "../lib/token-auth.ts";
import { resolveOrigin } from "../lib/origin.ts";
import type { AppEnv } from "../types.ts";

/**
 * WebSocket upgrade endpoints. Token validation happens here so the Durable
 * Object only receives actor ids. Errors use the namespace envelope of the
 * path (`mastodon` for `/api/v1/streaming`, `misskey` for `/streaming`).
 */

export const streamingRoutes = new Hono<AppEnv>();

streamingRoutes.get("/api/v1/streaming", async (c) => {
  const parsed = validate(mastodonStreamSchema, c.req.query());
  if (!parsed.ok) {
    return mastodonError(c, "invalid_request", parsed.message, 400);
  }
  const stream = parsed.value.stream;
  const kind: StreamingKind =
    stream === "public"
      ? "mastodon-public"
      : stream === "local"
        ? "mastodon-local"
        : "mastodon-user";
  return await upgrade(c, "mastodon", () => kind);
});

streamingRoutes.get(
  "/streaming",
  async (c) => await upgrade(c, "misskey", () => "misskey"),
);

async function upgrade(
  c: Context<AppEnv>,
  namespace: "mastodon" | "misskey",
  kindOf: (c: Context<AppEnv>) => StreamingKind,
): Promise<Response> {
  const reject = (message: string, status: 400 | 401) =>
    namespace === "mastodon"
      ? mastodonError(
          c,
          status === 401 ? "invalid_token" : "invalid_request",
          message,
          status,
        )
      : misskeyError(
          c,
          status === 401 ? "AUTHENTICATION_REQUIRED" : "INVALID_PARAM",
          message,
          status,
        );

  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
    return reject("expected websocket upgrade", 400);
  }

  const kind = kindOf(c);
  const anonymousAllowed =
    namespace === "misskey" ||
    kind === "mastodon-public" ||
    kind === "mastodon-local";

  const headers = new Headers(c.req.raw.headers);
  // Never forward client-controlled values for the internal streaming
  // protocol. Authentication state reaches the DO only as a Worker-signed
  // ticket below.
  for (const name of Array.from(headers.keys())) {
    if (name.toLowerCase().startsWith("x-stream-")) headers.delete(name);
  }
  headers.set("x-stream-kind", kind);

  const raw =
    c.req.query("access_token") ??
    c.req.query("i") ??
    authorizationBearer(c.req.raw);

  const stub = c.env.STREAMING.get(c.env.STREAMING.idFromName("hub"));
  if (raw == null || raw === "") {
    if (!anonymousAllowed) {
      return reject(
        namespace === "mastodon"
          ? "The access token is invalid"
          : "Authentication required.",
        401,
      );
    }
    return await stub.fetch(
      new Request(c.req.raw.url, { method: "GET", headers }),
    );
  }

  const origin = resolveOrigin(c.env, c.req.raw);
  const session = await authenticateToken(c.env, origin, raw);
  if (session == null) {
    return reject(
      namespace === "mastodon"
        ? "The access token is invalid"
        : "Authentication required.",
      401,
    );
  }

  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  if (c.env.USER_KEK == null) {
    throw new Error("USER_KEK is not configured");
  }
  headers.set(
    "x-stream-ticket",
    await createStreamingTicket(c.env.USER_KEK, actor.id, kind),
  );
  return await stub.fetch(
    new Request(c.req.raw.url, { method: "GET", headers }),
  );
}
