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
  | "CREDENTIAL_REQUIRED"
  | "PERMISSION_DENIED"
  | "ALREADY_FOLLOWING"
  | "NOT_FOLLOWING"
  | "ALREADY_FAVORITED"
  | "NOT_FAVORITED"
  | "NOT_REACTED"
  | "NO_POLL"
  | "INVALID_CHOICE"
  | "ALREADY_VOTED"
  | "ALREADY_EXPIRED"
  | "ALREADY_FAVORITED_POLL"
  | "CANNOT_CREATE_ALREADY_EXPIRED_POLL"
  | "FOLLOWEE_IS_YOURSELF"
  | "FORBIDDEN"
  | "FORBIDDEN_TO_SET_YOURSELF"
  | "RESTRICTED_BY_ROLE"
  | "EXCEEDED_LIMIT_OF_CREATE_INVITE_CODE"
  | "NO_SUCH_INVITE_CODE"
  | "CAN_NOT_DELETE_INVITE_CODE"
  | "ACCESS_DENIED"
  | "REACTIONS_NOT_PUBLIC"
  | "ALREADY_REACTED"
  | "CANNOT_RENOTE_DUE_TO_VISIBILITY"
  | "BOTH_WITH_REPLIES_AND_WITH_FILES"
  | "NO_SUCH_NOTIFICATION"
  | "INVALID_PARAM"
  | "NO_SUCH_USER"
  | "NO_SUCH_NOTE"
  | "NO_SUCH_OBJECT"
  | "NO_SUCH_EMOJI"
  | "NO_SUCH_ANNOUNCEMENT"
  | "NO_SUCH_HASHTAG"
  | "NO_SUCH_FILE"
  | "NO_SUCH_AVATAR"
  | "NO_SUCH_BANNER"
  | "AVATAR_NOT_AN_IMAGE"
  | "BANNER_NOT_AN_IMAGE"
  | "AVATAR_IS_SENSITIVE"
  | "BANNER_IS_SENSITIVE"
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
  CREDENTIAL_REQUIRED: "1384574d-a912-4b81-8601-c7b1c4085df1",
};

export function misskeyError(
  c: Context<AppEnv>,
  code: MisskeyErrorCode,
  message: string,
  status: ContentfulStatusCode = 400,
) {
  const requestId = c.get("requestId") ?? crypto.randomUUID();
  const id = MISSKEY_ERROR_IDS[code] ?? requestId;
  return c.json(
    {
      error: {
        code,
        message,
        id,
        kind: code === "INTERNAL_ERROR" ? "server" : "client",
        requestId,
      },
    },
    status,
  );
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
