import { stringValue } from "../../lib/http.ts";

/**
 * MiAuth request parameters.
 *
 * A client invents the session UUID and opens `/miauth/:session` with `name`,
 * `callback`, and `permission`. These helpers validate the path id and extract
 * the session fields; token issuance stays in the domain/route layers.
 */

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidSessionId(id: string): boolean {
  return SESSION_ID_PATTERN.test(id);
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

export function parseMiauthSessionInput(
  values: Record<string, unknown>,
): MiauthSessionInput {
  return {
    appName: stringValue(values, "name")?.slice(0, 100) ?? null,
    callback: httpUrlOrNull(stringValue(values, "callback")),
    scopes: normalizePermissions(stringValue(values, "permission")),
  };
}
