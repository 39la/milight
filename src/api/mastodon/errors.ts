import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { AppEnv } from "../../types.ts";

/**
 * Mastodon clients expect a flat JSON error object:
 *
 *     { "error": "message" }
 *
 * The code is internal. It keeps call sites on one vocabulary for logs and
 * tests, but Mastodon has no error code field, so it is never serialized.
 */
export type MastodonErrorCode =
  | "invalid_request"
  | "invalid_token"
  | "insufficient_scope"
  | "not_found"
  | "conflict"
  | "internal_error";

/**
 * Keep this serializer free of Hono routing concerns so that routes,
 * serializers, and future services can all reuse it.
 */
export function mastodonError(
  c: Context<AppEnv>,
  code: MastodonErrorCode,
  message: string,
  status: ContentfulStatusCode,
) {
  return c.json({ error: message }, status);
}

export function mastodonNotFound(c: Context<AppEnv>) {
  return mastodonError(c, "not_found", "not found", 404);
}
