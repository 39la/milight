import type { Env } from "../env.ts";

export const FALLBACK_ORIGIN = "http://localhost:8787";

/**
 * Resolves the canonical origin used for Actor IDs, WebFinger, and signed
 * requests. The configured value wins; otherwise the request origin is used,
 * and Queue consumers fall back to the local development origin.
 */
export function resolveOrigin(env: Env, request?: Request): string {
  const configured = env.INSTANCE_ORIGIN?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (request) return new URL(request.url).origin;
  return FALLBACK_ORIGIN;
}
