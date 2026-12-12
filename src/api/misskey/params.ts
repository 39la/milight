import type { Context } from "hono";
import * as v from "valibot";

import type { Visibility } from "../../domain/posts.ts";

import type { AppEnv } from "../../types.ts";
import { isRecord } from "../../lib/http.ts";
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
  sinceDate?: string;
  untilDate?: string;
  ascending?: boolean;
}

export function parsePagination(
  params: Params,
  fallback = 10,
  max = 100,
): MisskeyPagination {
  const limit = v.safeParse(integerParamSchema, params.limit);
  const untilId = v.safeParse(misskeyIdSchema, params.untilId);
  const sinceId = v.safeParse(misskeyIdSchema, params.sinceId);
  const sinceDate = v.safeParse(integerParamSchema, params.sinceDate);
  const untilDate = v.safeParse(integerParamSchema, params.untilDate);
  return {
    limit: limit.success
      ? Math.min(Math.max(Math.floor(limit.output), 1), max)
      : fallback,
    maxId: untilId.success ? untilId.output : undefined,
    sinceId: sinceId.success ? sinceId.output : undefined,
    sinceDate: sinceDate.success
      ? new Date(sinceDate.output).toISOString()
      : undefined,
    untilDate: untilDate.success
      ? new Date(untilDate.output).toISOString()
      : undefined,
    ascending: sinceId.success && !untilId.success,
  };
}

export type UserRef =
  | { userId: string }
  | { username: string; host: string | null };

export const userRefSchema = v.union([
  v.object({ userId: misskeyIdSchema }),
  v.object({
    username: v.pipe(v.string(), v.minLength(1)),
    host: v.optional(v.nullable(v.string())),
  }),
]);

export function parseUserRef(params: Params): UserRef | null {
  const parsed = v.safeParse(userRefSchema, params);
  if (!parsed.success) return null;
  if ("userId" in parsed.output) return { userId: parsed.output.userId };
  return {
    username: parsed.output.username,
    host: parsed.output.host ?? null,
  };
}

export function parseNoteId(params: Params): string | null {
  const parsed = v.safeParse(misskeyIdSchema, params.noteId);
  return parsed.success ? parsed.output : null;
}

const MISSKEY_VISIBILITY = {
  public: "public",
  home: "unlisted",
  followers: "followers",
  specified: "direct",
} as const satisfies Record<string, Visibility>;

const misskeyVisibilitySchema = v.picklist(
  Object.keys(MISSKEY_VISIBILITY) as Array<keyof typeof MISSKEY_VISIBILITY>,
);

/** Misskey visibility → the server's vocabulary. */
export function parseVisibility(
  value: string | null,
): Visibility | undefined | "invalid" {
  if (value == null || value === "") return undefined;
  const parsed = v.safeParse(misskeyVisibilitySchema, value);
  return parsed.success ? MISSKEY_VISIBILITY[parsed.output] : "invalid";
}
