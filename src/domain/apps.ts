import { ulid } from "ulid";

import { insertApp } from "../db/tables/auth.ts";
import type { Env } from "../env.ts";
import { oauthApi } from "../lib/oauth.ts";
import { joinScopes, normalizeScopes } from "../lib/scopes.ts";
import { hashToken } from "../lib/crypto.ts";

/**
 * Mastodon's proprietary application registration (`POST /api/v1/apps`).
 *
 * The OAuth provider owns the client registry; this module validates the
 * Mastodon-shaped input, creates the client, and stores the display-side row
 * in D1.
 */

export type AppRegistrationError =
  | "missing_redirect_uris"
  | "invalid_redirect_uri"
  | "unsupported_scope"
  | "redirect_uri_not_allowed"
  | "client_secret_missing";

export interface RegisteredApp {
  id: string;
  name: string;
  website: string | null;
  redirectUris: string[];
  clientId: string;
  clientSecret: string;
  scopes: string;
}

export interface RegisterAppInput {
  name: string;
  website: string | null;
  redirectUris: string[];
  scopes: unknown;
}

export type AppRegistrationResult =
  | { ok: true; app: RegisteredApp }
  | { ok: false; reason: AppRegistrationError };

function isAllowedRedirectUri(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "http:" ||
      url.protocol === "https:" ||
      url.protocol === "urn:"
    );
  } catch {
    return false;
  }
}

export async function registerApp(
  env: Env,
  origin: string,
  input: RegisterAppInput,
): Promise<AppRegistrationResult> {
  if (input.redirectUris.length === 0) {
    return { ok: false, reason: "missing_redirect_uris" };
  }
  if (input.redirectUris.some((uri) => !isAllowedRedirectUri(uri))) {
    return { ok: false, reason: "invalid_redirect_uri" };
  }

  const requested = normalizeScopes(
    input.scopes as string | string[] | undefined,
  );
  if (requested == null) return { ok: false, reason: "unsupported_scope" };
  const scopes = requested.length > 0 ? requested : ["read"];

  let client;
  try {
    client = await (
      await oauthApi(env, origin)
    ).createClient({
      clientName: input.name,
      redirectUris: input.redirectUris,
    });
  } catch {
    return { ok: false, reason: "redirect_uri_not_allowed" };
  }
  if (client.clientSecret == null)
    return { ok: false, reason: "client_secret_missing" };

  const id = ulid();
  await insertApp(env.DB, {
    id,
    client_id: client.clientId,
    client_secret_hash: await hashToken(client.clientSecret),
    name: input.name,
    redirect_uris: JSON.stringify(input.redirectUris),
    scopes: joinScopes(scopes),
    website: input.website,
    created_at: new Date().toISOString(),
  });

  return {
    ok: true,
    app: {
      id,
      name: input.name,
      website: input.website,
      redirectUris: input.redirectUris,
      clientId: client.clientId,
      clientSecret: client.clientSecret,
      scopes: joinScopes(scopes),
    },
  };
}
