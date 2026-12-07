/**
 * Application-level errors and the per-namespace error shapes.
 *
 * Routes throw `AppError` for failures that have a known HTTP status. The
 * top-level `onError` handler in `app.ts` turns any thrown value into the
 * error shape of the namespace that owns the request path, so a Mastodon
 * client never receives a Misskey envelope (or plain text) by accident.
 *
 * This module stays free of Hono types: it only describes errors and
 * computes response bodies. `app.ts` owns the actual `Response` creation.
 */

export type ErrorNamespace =
  | "mastodon"
  | "misskey"
  | "admin"
  | "oauth"
  | "generic";

export interface ErrorDescription {
  status: number;
  code: string;
  message: string;
}

/** An error with an explicit status and machine-readable code. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(
    status: number,
    code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AppError";
    this.status = status;
    this.code = code;
  }
}

export function isAppError(value: unknown): value is AppError {
  return value instanceof AppError;
}

/**
 * Picks the error envelope from the request path. The order matters:
 * `/api/v1` and `/api/v2` are Mastodon, the rest of `/api` is Misskey.
 */
export function errorNamespaceForPath(path: string): ErrorNamespace {
  if (path === "/api/v1" || path.startsWith("/api/v1/")) return "mastodon";
  if (path === "/api/v2" || path.startsWith("/api/v2/")) return "mastodon";
  if (path === "/api" || path.startsWith("/api/")) return "misskey";
  if (path === "/admin" || path.startsWith("/admin/")) return "admin";
  if (
    path === "/oauth" ||
    path.startsWith("/oauth/") ||
    path === "/.well-known/oauth-authorization-server"
  ) {
    return "oauth";
  }
  return "generic";
}

/**
 * Normalizes any thrown value. Server errors keep their details in the log
 * but expose only a generic message to the client. Client errors are safe to
 * surface as-is.
 */
export function describeError(error: unknown): ErrorDescription {
  if (isAppError(error)) {
    return {
      status: error.status,
      code: error.code,
      message: error.status >= 500 ? "internal server error" : error.message,
    };
  }
  return {
    status: 500,
    code: "internal_error",
    message: "internal server error",
  };
}

/** Description used by `notFound` handlers and unknown-path catch-alls. */
export function notFoundDescription(
  namespace: ErrorNamespace,
): ErrorDescription {
  if (namespace === "misskey") {
    return {
      status: 404,
      code: "NO_SUCH_ENDPOINT",
      message: "No such endpoint.",
    };
  }
  return { status: 404, code: "not_found", message: "not_found" };
}

/**
 * Renders an error description in the envelope expected by the namespace.
 * Misskey embeds the request id so clients can quote it in bug reports.
 */
export function errorBody(
  namespace: ErrorNamespace,
  description: ErrorDescription,
  requestId: string,
): Record<string, unknown> {
  switch (namespace) {
    case "misskey":
      return {
        error: {
          code: description.code,
          message: description.message,
          id: requestId,
        },
      };
    case "oauth":
      return {
        error:
          description.code === "internal_error"
            ? "server_error"
            : description.code,
        error_description: description.message,
      };
    case "mastodon":
    case "admin":
    case "generic":
      return { error: description.message };
  }
}

/** Compile-time exhaustiveness check for error unions. */
export function assertNever(value: never): never {
  throw new Error(`unhandled: ${String(value)}`);
}
