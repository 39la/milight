/**
 * Scope vocabulary shared by OAuth app registration, authorization, and the
 * API facades.
 *
 * The list matches the Mastodon-compatible scopes. Keep unknown scopes out of
 * tokens: a client that asks for something we do not understand would silently
 * receive more authority than the server can enforce.
 */

export const SUPPORTED_SCOPES = [
  "read",
  "write",
  "follow",
  "push",
  "admin:read",
  "admin:write",
] as const;

export type Scope = (typeof SUPPORTED_SCOPES)[number];

/** Scopes issued to the official Misskey client after a passkey sign-in. */
export const MISSKEY_CLIENT_SCOPES = [
  "read",
  "write",
  "follow",
  "push",
] as const;

const SUPPORTED = new Set<string>(SUPPORTED_SCOPES);

/**
 * Splits a scope string (or array of strings) into unique, supported scopes.
 * Returns `null` when any scope is unknown so callers can answer
 * `invalid_scope`.
 */
export function normalizeScopes(
  input: string | string[] | null | undefined,
): string[] | null {
  const raw = Array.isArray(input) ? input.join(" ") : (input ?? "");
  const scopes: string[] = [];
  for (const part of raw.split(/\s+/)) {
    if (part === "" || scopes.includes(part)) continue;
    if (!SUPPORTED.has(part)) return null;
    scopes.push(part);
  }
  return scopes;
}

/** Joins scopes in the storage representation (space-separated). */
export function joinScopes(scopes: readonly string[]): string {
  return scopes.join(" ");
}

/** Splits a stored space-separated scope column. */
export function splitScopes(stored: string): string[] {
  return stored.split(/\s+/).filter((scope) => scope !== "");
}

/** OAuth `write` or any Misskey `write:*` permission. */
export function allowsWrite(scopes: readonly string[]): boolean {
  return scopes.some(
    (scope) => scope === "write" || scope.startsWith("write:"),
  );
}

/** `follow` scope or any write scope may change follow state. */
export function allowsFollow(scopes: readonly string[]): boolean {
  return (
    allowsWrite(scopes) ||
    scopes.some((scope) => scope === "follow" || scope.startsWith("follow:"))
  );
}
