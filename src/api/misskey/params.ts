import type { Context } from "hono";
import * as v from "valibot";

import type { Visibility } from "../../domain/posts.ts";

import type { AppEnv } from "../../types.ts";
import { isRecord, stringValue } from "../../lib/http.ts";
import { integerParamSchema, misskeyIdSchema } from "./schemas.ts";

/**
 * Misskey request parameters.
 *
 * Most endpoints accept a JSON body and also query-string parameters with the
 * same names. `readParams` merges them; endpoint schemas in `schemas.ts`
 * validate the shape, and the small helpers here cover the shared cases that
 * are intentionally lenient.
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
  const limit = v.safeParse(integerParamSchema, params.limit);
  const untilId = v.safeParse(misskeyIdSchema, params.untilId);
  const sinceId = v.safeParse(misskeyIdSchema, params.sinceId);
  return {
    limit: limit.success
      ? Math.min(Math.max(Math.floor(limit.output), 1), max)
      : fallback,
    maxId: untilId.success ? untilId.output : undefined,
    sinceId: sinceId.success ? sinceId.output : undefined,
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
