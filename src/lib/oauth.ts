import type {
  OAuthAuthorizationServer,
  OAuthHelpers,
  ValidatedAccessToken,
} from "@cloudflare/workers-oauth-provider";

import type { Env } from "../env.ts";
import { SUPPORTED_SCOPES } from "./scopes.ts";

/**
 * OAuth 2.1 provider glue.
 *
 * Protocol state (clients, grants, codes, tokens) lives in `OAUTH_KV` and is
 * owned by `@cloudflare/workers-oauth-provider`. Only the application-owned
 * authorization page and the Mastodon-shaped registration adapter live here.
 */

/** Props stored with every grant and returned by {@link validateOAuthToken}. */
export interface OAuthProps {
  userId: string;
}

const servers = new Map<string, OAuthAuthorizationServer<Env>>();

type OAuthProviderModule = typeof import("@cloudflare/workers-oauth-provider");
let providerPromise: Promise<OAuthProviderModule> | null = null;

/**
 * Loads the OAuth provider lazily.
 *
 * The provider imports `cloudflare:workers`, which keeps it out of Node-based
 * tooling (Hono CLI benchmark) and lets the Worker skip it on cold starts that
 * never touch OAuth.
 */
async function loadOAuthProvider(): Promise<OAuthProviderModule> {
  providerPromise ??= import("@cloudflare/workers-oauth-provider");
  return await providerPromise;
}

/** Access tokens have no practical expiry in Mastodon; ten years is enough. */
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;
/** Refresh tokens rotate; the previous one stays valid for a short grace. */
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 90;

/** The protected resource that API requests authenticate against. */
export function oauthResource(origin: string): string {
  return `${origin}/api`;
}

/**
 * Returns the provider instance for an origin. API tokens are validated per
 * origin, so tests and local development can use a different host than
 * production without sharing state.
 */
export async function oauthServer(
  origin: string,
): Promise<OAuthAuthorizationServer<Env>> {
  const existing = servers.get(origin);
  if (existing != null) return existing;

  const { OAuthAuthorizationServer: Provider } = await loadOAuthProvider();
  const resource = oauthResource(origin);
  const server = new Provider<Env>({
    issuer: origin,
    resources: [resource],
    scopesSupported: [...SUPPORTED_SCOPES],
    authorizeEndpoint: `${origin}/oauth/authorize`,
    tokenEndpoint: `${origin}/oauth/token`,
    accessTokenTTL: ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTTL: REFRESH_TOKEN_TTL_SECONDS,
    // Mastodon clients still use `urn:ietf:wg:oauth:2.0:oob`. The application
    // registration adapter restricts what it will accept.
    allowPrivateUseRedirectUris: true,
  });
  servers.set(origin, server);
  return server;
}

/** Helpers for the application-owned authorization page and app registration. */
export async function oauthApi(
  env: Env,
  origin: string,
): Promise<OAuthHelpers> {
  return (await oauthServer(origin)).getOAuthApi(env);
}

export interface OAuthAuthorizationErrorInfo {
  description: string;
  redirectTo: string | null;
}

/** Extracts the display fields when an error came from consent parsing. */
export async function getOAuthAuthorizationError(
  error: unknown,
): Promise<OAuthAuthorizationErrorInfo | null> {
  const { AuthorizationError } = await loadOAuthProvider();
  if (!(error instanceof AuthorizationError)) return null;
  return {
    description: error.description,
    redirectTo: error.redirectTo ?? null,
  };
}

/** Validates a bearer token for the `/api` resource. */
export async function validateOAuthToken(
  env: Env,
  origin: string,
  token: string,
): Promise<ValidatedAccessToken<OAuthProps> | null> {
  return await (
    await oauthServer(origin)
  ).validateToken(oauthResource(origin), token, env);
}
