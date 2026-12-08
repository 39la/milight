import { Hono } from "hono";
import type { Context } from "hono";

import { mastodonError } from "../../api/mastodon/errors.ts";
import {
  parseBasicAuth,
  parseAppRegistrationInput,
} from "../../api/mastodon/params.ts";
import { findAppByClientId, type AppRecord } from "../../db/tables/auth.ts";
import { registerApp, type AppRegistrationError } from "../../domain/apps.ts";
import { authenticateRequest } from "../../lib/token-auth.ts";
import { hashToken, safeEqual } from "../../lib/crypto.ts";
import { assertNever } from "../../lib/errors.ts";
import { readRequestObject } from "../../lib/http.ts";
import * as v from "valibot";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";

/** Mastodon application registration and verification. */
export const appsRoutes = new Hono<AppEnv>();

const redirectUrisSchema = v.array(v.string());

function parseRedirectUris(stored: string): string[] {
  try {
    const parsed = v.safeParse(redirectUrisSchema, JSON.parse(stored));
    return parsed.success ? parsed.output : [];
  } catch {
    return [];
  }
}

function serializeApp(app: AppRecord) {
  const redirectUris = parseRedirectUris(app.redirect_uris);
  return {
    id: app.id,
    name: app.name,
    website: app.website,
    redirect_uri: redirectUris[0] ?? "",
    redirect_uris: redirectUris,
    client_id: app.client_id,
    scopes: app.scopes,
    vapid_key: "",
  };
}

async function appFromBasicAuth(c: Context<AppEnv>): Promise<AppRecord | null> {
  const credentials = parseBasicAuth(c.req.raw);
  if (credentials == null) return null;

  const app = await findAppByClientId(c.env.DB, credentials.clientId);
  if (app == null) return null;
  const matches = await safeEqual(
    await hashToken(credentials.clientSecret),
    app.client_secret_hash,
  );
  return matches ? app : null;
}

function appRegistrationError(
  c: Context<AppEnv>,
  error: AppRegistrationError,
): Response {
  switch (error) {
    case "missing_redirect_uris":
      return mastodonError(
        c,
        "invalid_request",
        "redirect_uris is required",
        400,
      );
    case "invalid_redirect_uri":
      return mastodonError(
        c,
        "invalid_request",
        "redirect_uris must be absolute URIs",
        422,
      );
    case "unsupported_scope":
      return mastodonError(c, "invalid_request", "unsupported scope", 422);
    case "redirect_uri_not_allowed":
      return mastodonError(
        c,
        "invalid_request",
        "redirect_uris are not allowed",
        422,
      );
    case "client_secret_missing":
      return mastodonError(
        c,
        "internal_error",
        "client registration failed",
        500,
      );
    default:
      return assertNever(error);
  }
}

appsRoutes.post("/", async (c) => {
  const values = await readRequestObject(c);
  const result = await registerApp(
    c.env,
    resolveOrigin(c.env, c.req.raw),
    parseAppRegistrationInput(values),
  );
  if (!result.ok) return appRegistrationError(c, result.reason);

  const app = result.app;
  return c.json({
    id: app.id,
    name: app.name,
    website: app.website,
    redirect_uri: app.redirectUris[0],
    redirect_uris: app.redirectUris,
    client_id: app.clientId,
    client_secret: app.clientSecret,
    scopes: app.scopes,
    vapid_key: "",
  });
});

appsRoutes.get("/verify_credentials", async (c) => {
  const session = await authenticateRequest(c);
  if (session != null && session.clientId != null) {
    const app = await findAppByClientId(c.env.DB, session.clientId);
    if (app != null) return c.json(serializeApp(app));
  }

  const app = await appFromBasicAuth(c);
  if (app == null) {
    c.header("WWW-Authenticate", 'Bearer realm="Mastodon"');
    return mastodonError(
      c,
      "invalid_token",
      "The access token is invalid",
      401,
    );
  }
  return c.json(serializeApp(app));
});
