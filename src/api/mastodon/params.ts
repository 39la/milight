import * as v from "valibot";

import type { Visibility } from "../../domain/posts.ts";
import { splitStringValues } from "../../lib/http.ts";

/**
 * Mastodon request parameters.
 *
 * These functions only extract shape. Semantic validation (redirect URI
 * policy, scopes, client registration) belongs to `domain/apps.ts`.
 */

const intParam = v.pipe(
  v.union([v.number(), v.string()]),
  v.transform((value) => Number(value)),
);

const mastodonPaginationSchema = v.object({
  limit: v.optional(intParam),
  max_id: v.optional(v.string()),
  since_id: v.optional(v.string()),
  min_id: v.optional(v.string()),
});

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
  const parsed = v.safeParse(mastodonPaginationSchema, query);
  if (!parsed.success) {
    return {
      limit: fallback,
      maxId: query.max_id,
      sinceId: query.since_id ?? query.min_id,
    };
  }
  const limit = parsed.output.limit;
  return {
    limit:
      limit != null && Number.isFinite(limit) && limit > 0
        ? Math.min(limit, max)
        : fallback,
    maxId: parsed.output.max_id,
    sinceId: parsed.output.since_id ?? parsed.output.min_id,
  };
}

const appRegistrationSchema = v.object({
  client_name: v.optional(v.pipe(v.string(), v.maxLength(100))),
  website: v.optional(v.nullable(v.string())),
  scopes: v.unknown(),
});

export interface AppRegistrationInput {
  name: string;
  website: string | null;
  redirectUris: string[];
  scopes: unknown;
}

export function parseAppRegistrationInput(
  values: Record<string, unknown>,
): AppRegistrationInput {
  const parsed = v.safeParse(appRegistrationSchema, values);
  const output = parsed.success
    ? parsed.output
    : { client_name: undefined, website: null };
  return {
    name: (output.client_name ?? "milight client").slice(0, 100),
    website: output.website ?? null,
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

const MASTODON_VISIBILITY = {
  public: "public",
  unlisted: "unlisted",
  // Mastodon's vocabulary calls followers-only "private".
  private: "followers",
  // Tolerated for internal/tooling callers.
  followers: "followers",
  direct: "direct",
} as const satisfies Record<string, Visibility>;

const mastodonVisibilitySchema = v.picklist(
  Object.keys(MASTODON_VISIBILITY) as Array<keyof typeof MASTODON_VISIBILITY>,
);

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
  const parsed = v.safeParse(mastodonVisibilitySchema, value);
  return parsed.success ? MASTODON_VISIBILITY[parsed.output] : "invalid";
}

const notificationTypeSchema = v.picklist([
  "follow",
  "favourite",
  "reblog",
  "mention",
  "follow_request",
  "reaction",
]);

type NotificationType = v.InferOutput<typeof notificationTypeSchema>;

/** Parses the `types[]` filter on `/api/v1/notifications`. */
export function parseNotificationTypes(values: string[]): NotificationType[] {
  return values.flatMap((value) => {
    const parsed = v.safeParse(notificationTypeSchema, value);
    return parsed.success ? [parsed.output] : [];
  });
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
