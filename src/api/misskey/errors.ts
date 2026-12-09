import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { AppEnv } from "../../types.ts";

/**
 * Misskey clients expect a nested JSON error object:
 *
 *     { "error": { "code": "NO_SUCH_ENDPOINT", "message": "...", "id": "..." } }
 *
 * `code` is the machine-readable error, and `id` is a **fixed UUID per error
 * type** that Misskey clients dispatch on. For example, the official client
 * recognises a revoked token by `b0a7f5f8-dc2f-4171-b91f-de88ad238e14`, not by
 * the `code` string. We keep the per-request id in `requestId` (and in the
 * `X-Request-Id` header) so logs and bug reports still have a trace id.
 */
export type MisskeyErrorCode =
  | "NO_SUCH_ENDPOINT"
  | "NOT_IMPLEMENTED"
  | "AUTHENTICATION_REQUIRED"
  | "AUTHENTICATION_FAILED"
  | "PERMISSION_DENIED"
  | "ALREADY_FOLLOWING"
  | "ALREADY_REACTED"
  | "NO_SUCH_NOTIFICATION"
  | "INVALID_PARAM"
  | "NO_SUCH_USER"
  | "NO_SUCH_NOTE"
  | "NO_SUCH_OBJECT"
  | "NO_SUCH_EMOJI"
  | "NO_SUCH_ANNOUNCEMENT"
  | "NO_SUCH_HASHTAG"
  | "NO_SUCH_FILE"
  | "NO_SUCH_SESSION"
  | "NO_SUCH_KEY"
  | "INTERNAL_ERROR";

/**
 * Error UUIDs that Misskey clients compare against. Only codes the official
 * client actually switches on belong here; everything else falls back to the
 * request id so it stays traceable.
 */
const MISSKEY_ERROR_IDS: Partial<Record<MisskeyErrorCode, string>> = {
  AUTHENTICATION_REQUIRED: "b0a7f5f8-dc2f-4171-b91f-de88ad238e14",
  AUTHENTICATION_FAILED: "b0a7f5f8-dc2f-4171-b91f-de88ad238e14",
};

export function misskeyError(
  c: Context<AppEnv>,
  code: MisskeyErrorCode,
  message: string,
  status: ContentfulStatusCode = 400,
) {
  const requestId = c.get("requestId") ?? crypto.randomUUID();
  const id = MISSKEY_ERROR_IDS[code] ?? requestId;
  return c.json({ error: { code, message, id, requestId } }, status);
}

export function misskeyNotImplemented(c: Context<AppEnv>) {
  return misskeyError(
    c,
    "NOT_IMPLEMENTED",
    "This endpoint is not available yet.",
    501,
  );
}

export function misskeyUnknownEndpoint(c: Context<AppEnv>) {
  return misskeyError(c, "NO_SUCH_ENDPOINT", "No such endpoint.", 404);
}
