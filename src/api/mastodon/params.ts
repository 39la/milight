import type { Visibility } from "../../domain/posts.ts";
import { splitStringValues, stringValue } from "../../lib/http.ts";

/**
 * Mastodon request parameters.
 *
 * These functions only extract shape. Semantic validation (redirect URI
 * policy, scopes, client registration) belongs to `domain/apps.ts`.
 */

export interface MastodonPagination {
  limit: number;
  maxId?: string;
  sinceId?: string;
}

export function parsePagination(
  query: Record<string, string | undefined>,
  fallback = 20,
  max = 40,
): MastodonPagination {
  const parsed = Number.parseInt(query.limit ?? "", 10);
  return {
    limit:
      Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback,
    maxId: query.max_id,
    sinceId: query.since_id ?? query.min_id,
  };
}

export interface AppRegistrationInput {
  name: string;
  website: string | null;
  redirectUris: string[];
  scopes: unknown;
}

export function parseAppRegistrationInput(
  values: Record<string, unknown>,
): AppRegistrationInput {
  return {
    name: (stringValue(values, "client_name") ?? "FediFaaS client").slice(
      0,
      100,
    ),
    website: stringValue(values, "website"),
    redirectUris: splitStringValues(values, [
      "redirect_uris",
      "redirect_uris[]",
      "redirect_uri",
    ]),
    scopes: values.scopes,
  };
}

export interface BasicAuthCredentials {
  clientId: string;
  clientSecret: string;
}

export function parseBasicAuth(request: Request): BasicAuthCredentials | null {
  const header = request.headers.get("authorization");
  if (!header?.toLowerCase().startsWith("basic ")) return null;

  try {
    const decoded = atob(header.slice("basic ".length).trim());
    const separator = decoded.indexOf(":");
    if (separator < 0) return null;
    return {
      clientId: decodeURIComponent(decoded.slice(0, separator)),
      clientSecret: decodeURIComponent(decoded.slice(separator + 1)),
    };
  } catch {
    return null;
  }
}

const VISIBILITY_INPUTS: Record<string, Visibility> = {
  public: "public",
  unlisted: "unlisted",
  // Mastodon's vocabulary calls followers-only "private".
  private: "followers",
  // Tolerated for internal/tooling callers.
  followers: "followers",
  direct: "direct",
};

/**
 * Request visibility → the server's vocabulary.
 *
 * Returns `undefined` when omitted (caller decides the default) and `"invalid"`
 * when the value is present but unknown, so the route can reject it instead of
 * silently posting publicly.
 */
export function parseVisibility(
  value: unknown,
): Visibility | undefined | "invalid" {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string") return "invalid";
  return VISIBILITY_INPUTS[value] ?? "invalid";
}

/** Parses the `types[]` filter on `/api/v1/notifications`. */
export function parseNotificationTypes(
  values: string[],
): Array<"follow" | "favourite" | "reblog" | "mention" | "reaction"> {
  return values.filter(
    (
      value,
    ): value is "follow" | "favourite" | "reblog" | "mention" | "reaction" =>
      value === "follow" ||
      value === "favourite" ||
      value === "reblog" ||
      value === "mention" ||
      value === "reaction",
  );
}

export interface MarkerEntry {
  timeline: string;
  lastReadId: string;
}

/** `home[last_read_id]` (form) or `{ home: { last_read_id } }` (JSON). */
export function parseMarkers(values: Record<string, unknown>): MarkerEntry[] {
  const out: MarkerEntry[] = [];
  for (const [key, value] of Object.entries(values)) {
    const match = key.match(/^([a-z_]+)\[last_read_id\]$/);
    if (match != null && typeof value === "string") {
      out.push({ timeline: match[1]!, lastReadId: value });
      continue;
    }
    if (typeof value === "object" && value != null && !Array.isArray(value)) {
      const lastRead = (value as Record<string, unknown>).last_read_id;
      if (typeof lastRead === "string") {
        out.push({ timeline: key, lastReadId: lastRead });
      }
    }
  }
  return out;
}
