import type { Context } from "hono";

import type { AppEnv } from "../types.ts";

/** Reads a bearer token from `Authorization`, with the setup-token fallback. */
export function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (authorization?.toLowerCase().startsWith("bearer ")) {
    return authorization.slice("bearer ".length).trim();
  }
  return request.headers.get("x-setup-token");
}

/**
 * Reads query parameters plus a JSON or form body into one object. Form
 * values that repeat stay arrays so `redirect_uris` can be multi-valued.
 */
export async function readRequestObject(
  c: Context<AppEnv>,
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = { ...c.req.query() };
  if (c.req.method === "GET" || c.req.method === "HEAD") return values;

  const contentType = c.req.header("content-type") ?? "";

  try {
    if (contentType.includes("application/json")) {
      const body: unknown = await c.req.json();
      if (isRecord(body)) Object.assign(values, body);
    } else {
      const body = await c.req.parseBody();

      for (const [name, value] of Object.entries(body)) {
        if (typeof value === "string") {
          values[name] = value;
        } else if (Array.isArray(value)) {
          const strings = value.filter(
            (item): item is string => typeof item === "string",
          );
          if (strings.length > 0) values[name] = strings;
        }
      }
    }
  } catch {
    // Empty or malformed bodies are handled by required-field checks.
  }
  return values;
}

/** Returns true for plain objects, excluding arrays and null. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/** Parses a JSON body into a plain object, or null for anything else. */
export async function readJsonObject(
  c: Context<AppEnv>,
): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await c.req.json();
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
}

/** Returns a trimmed non-empty string, or null. */
export function stringValue(
  values: Record<string, unknown>,
  name: string,
): string | null {
  const value = values[name];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** Returns the string value without trimming, or null. */
export function optionalString(
  values: Record<string, unknown>,
  name: string,
): string | null {
  const value = values[name];
  return typeof value === "string" ? value : null;
}

/** Returns string values from one field, flattening arrays. */
export function stringArrayValue(
  values: Record<string, unknown>,
  name: string,
): string[] {
  const value = values[name];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  return [];
}

/**
 * Collects string values from several aliases and splits each on whitespace
 * or commas. Useful for multi-valued form fields such as `redirect_uris`.
 */
export function splitStringValues(
  values: Record<string, unknown>,
  names: readonly string[],
  separator = /[\s,]+/,
): string[] {
  return names
    .flatMap((name) => stringArrayValue(values, name))
    .flatMap((value) => value.split(separator))
    .map((value) => value.trim())
    .filter((value) => value !== "");
}

/** Returns a finite integer from a number or numeric string, or null. */
export function numberValue(
  values: Record<string, unknown>,
  name: string,
): number | null {
  const value = values[name];
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number.parseInt(value, 10)
        : Number.NaN;
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Reads `name` and `name[]`, accepting a single value or an array. Mastodon
 * clients send bracketed arrays such as `types[]`; Misskey clients send plain
 * arrays in JSON.
 */
export function stringArrayParam(
  values: Record<string, unknown>,
  name: string,
): string[] {
  const out: string[] = [];
  for (const key of [name, `${name}[]`]) {
    const value = values[key];
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") out.push(item);
      }
    }
  }
  return out;
}

/** Form booleans arrive as `true`, `"true"`, or `"1"`. */
export function booleanValue(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "string") return value === "true" || value === "1";
  return false;
}
