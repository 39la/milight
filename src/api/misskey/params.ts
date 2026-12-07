import type { Context } from "hono";

import type { Visibility } from "../../domain/posts.ts";

import type { AppEnv } from "../../types.ts";
import { isRecord, numberValue, stringValue } from "../../lib/http.ts";
import type { ProfileField } from "../../db/schema.ts";

/**
 * Misskey request parameters.
 *
 * Most endpoints accept a JSON body and also query-string parameters with the
 * same names. `readParams` merges them; the parsers below extract the small
 * typed shapes the routes need.
 */

export type Params = Record<string, unknown>;

export async function readParams(c: Context<AppEnv>): Promise<Params> {
  const params: Params = { ...c.req.query() };
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    try {
      const body: unknown = await c.req.json();
      if (isRecord(body)) Object.assign(params, body);
    } catch {
      // An empty body is valid for endpoints that only need query params.
    }
  }
  return params;
}

/** Profile fields for `i/update`: at most 16 rows of name/value text. */
export function parseProfileFields(value: unknown): ProfileField[] | null {
  if (!Array.isArray(value)) return null;
  const fields: ProfileField[] = [];
  for (const item of value.slice(0, 16)) {
    if (!isRecord(item)) continue;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const fieldValue = typeof item.value === "string" ? item.value.trim() : "";
    if (name === "" && fieldValue === "") continue;
    fields.push({
      name: Array.from(name).slice(0, 255).join(""),
      value: Array.from(fieldValue).slice(0, 2048).join(""),
    });
  }
  return fields;
}

/** `YYYY-MM-DD`, or null to clear. */
export function parseBirthday(value: unknown): string | null | undefined {
  if (value === null || value === "") return null;
  if (typeof value !== "string") return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match == null) return undefined;
  const [, year, month, day] = match;
  const date = new Date(`${year}-${month}-${day}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return undefined;
  return `${year}-${month}-${day}`;
}

export interface MisskeyPagination {
  limit: number;
  maxId?: string;
  sinceId?: string;
}

export function parsePagination(
  params: Params,
  fallback = 10,
  max = 100,
): MisskeyPagination {
  const parsed = numberValue(params, "limit");
  return {
    limit:
      parsed == null || parsed < 1
        ? fallback
        : Math.min(Math.floor(parsed), max),
    maxId: stringValue(params, "untilId") ?? undefined,
    sinceId: stringValue(params, "sinceId") ?? undefined,
  };
}

export type UserRef =
  | { userId: string }
  | { username: string; host: string | null };

export function parseUserRef(params: Params): UserRef | null {
  const userId = stringValue(params, "userId");
  if (userId != null) return { userId };

  const username = stringValue(params, "username");
  if (username == null) return null;
  return { username, host: stringValue(params, "host") };
}

export function parseNoteId(params: Params): string | null {
  return stringValue(params, "noteId");
}

/** Misskey visibility → the server's vocabulary. */
export function parseVisibility(
  value: string | null,
): Visibility | undefined | "invalid" {
  if (value == null || value === "") return undefined;
  switch (value) {
    case "public":
      return "public";
    case "home":
      return "unlisted";
    case "followers":
      return "followers";
    case "specified":
      return "direct";
    default:
      return "invalid";
  }
}

const REACTION_SHORTCODE = /^:[a-zA-Z0-9_+-]+:$/;

/** Misskey reactions are one emoji or a `:shortcode:` custom emoji. */
export function isValidReaction(value: string): boolean {
  if (value.length === 0 || value.length > 100) return false;
  if (/\s/.test(value)) return false;
  return (
    REACTION_SHORTCODE.test(value) || /\p{Extended_Pictographic}/u.test(value)
  );
}
