import * as v from "valibot";

/**
 * MiAuth request parameters.
 *
 * A client invents the session UUID and opens `/miauth/:session` with `name`,
 * `callback`, and `permission`. These helpers validate the path id and extract
 * the session fields; token issuance stays in the domain/route layers.
 */

const sessionIdSchema = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,128}$/));

export function isValidSessionId(id: string): boolean {
  return v.safeParse(sessionIdSchema, id).success;
}

export interface MiauthSessionInput {
  appName: string | null;
  callback: string | null;
  scopes: string;
}

function httpUrlOrNull(value: string | null): string | null {
  if (value == null) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function normalizePermissions(raw: string | null): string {
  if (raw == null) return "read";
  const parts = raw
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  return parts.length === 0 ? "read" : [...new Set(parts)].join(" ");
}

const miauthInputSchema = v.object({
  name: v.optional(v.nullable(v.string())),
  callback: v.optional(v.nullable(v.string())),
  permission: v.optional(v.nullable(v.string())),
});

export function parseMiauthSessionInput(
  values: Record<string, unknown>,
): MiauthSessionInput {
  const parsed = v.safeParse(miauthInputSchema, values);
  const input = parsed.success ? parsed.output : {};
  return {
    appName: input.name == null ? null : input.name.slice(0, 100),
    callback: httpUrlOrNull(input.callback ?? null),
    scopes: normalizePermissions(input.permission ?? null),
  };
}
