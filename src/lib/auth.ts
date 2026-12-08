import type {
  OAuthAuthorizationServer,
  OAuthHelpers,
  ValidatedAccessToken,
} from "@cloudflare/workers-oauth-provider";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from "@simplewebauthn/server";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";

import {
  deleteLoginSession,
  findLoginSessionByHash,
  findTokenAuthByHash,
  findUserWithActorById,
  insertLoginSession,
  touchToken,
} from "../db/tables/auth.ts";
import type { ActorRecord } from "../db/tables/actors.ts";
import type { CredentialRecord } from "../db/tables/passkeys.ts";
import { findUserById, type UserRecord } from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import type { AppEnv } from "../types.ts";
import { generateToken, hashToken } from "./crypto.ts";
import { resolveOrigin } from "./origin.ts";

/**
 * Authentication and authorization for the API facades.
 *
 * Three mechanisms share this module because they overlap at the token
 * boundary:
 *
 * - OAuth 2.1 (Mastodon clients) is delegated to
 *   `@cloudflare/workers-oauth-provider`, which keeps clients, grants, codes,
 *   and tokens in `OAUTH_KV`.
 * - MiAuth (Misskey clients) stores only a token hash in D1.
 * - Browser sessions for the consent pages use a passkey login and a cookie.
 *
 * Passkey verification is a thin wrapper around `@simplewebauthn/server`; the
 * relying party comes from the canonical origin.
 */

/** Short-lived browser session used only by the consent pages. */
export const SESSION_COOKIE = "fedifaas_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
/** Avoid a D1 write on every authenticated request. */
const TOKEN_TOUCH_INTERVAL_MS = 60 * 1000;

/** Access tokens have no expiry in Mastodon; ten years is effectively forever. */
const ACCESS_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 365 * 10;
/** Matches the previous refresh-token lifetime. */
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 90;

/**
 * OAuth scope vocabulary shared by app registration and authorization.
 *
 * The list matches the required Mastodon-compatible scopes. Keep unknown
 * scopes out of tokens: a client that asks for something we do not enforce
 * would silently receive more authority than the server understands.
 */
export const SUPPORTED_SCOPES = [
  "read",
  "write",
  "follow",
  "push",
  "admin:read",
  "admin:write",
] as const;

export type Scope = (typeof SUPPORTED_SCOPES)[number];

const SUPPORTED = new Set<string>(SUPPORTED_SCOPES);

/**
 * Splits a scope string (or array of strings) into unique, supported scopes.
 * Returns `null` when any scope is unknown so callers can answer
 * `invalid_scope`.
 */
export function normalizeScopes(
  input: string | string[] | null | undefined,
): string[] | null {
  const raw = Array.isArray(input) ? input.join(" ") : (input ?? "");
  const scopes: string[] = [];
  for (const part of raw.split(/\s+/)) {
    if (part === "" || scopes.includes(part)) continue;
    if (!SUPPORTED.has(part)) return null;
    scopes.push(part);
  }
  return scopes;
}

/** Joins scopes in the storage representation (space-separated). */
export function joinScopes(scopes: readonly string[]): string {
  return scopes.join(" ");
}

/** Splits a stored space-separated scope column. */
export function splitScopes(stored: string): string[] {
  return stored.split(/\s+/).filter((scope) => scope !== "");
}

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

export interface AuthSession {
  user: UserRecord;
  /** Local actor for the user, when it already exists. */
  actor: ActorRecord | null;
  /**
   * OAuth client that requested this token. `null` for MiAuth tokens, which
   * have no application registration.
   */
  clientId: string | null;
  /** Granted scopes in the server's own vocabulary. */
  scope: string[];
}

/** Reads only `Authorization: Bearer`, never the admin setup-token header. */
export function authorizationBearer(request: Request): string | null {
  const value = request.headers.get("authorization");
  if (value?.toLowerCase().startsWith("bearer ")) {
    return value.slice("bearer ".length).trim() || null;
  }
  return null;
}

/**
 * Resolves a raw access token to its owner, or null when inactive.
 *
 * OAuth tokens live in `OAUTH_KV`; MiAuth tokens are rows in `tokens`
 * (`app_id IS NULL`). Try the OAuth provider first and keep the D1 fallback
 * only for MiAuth.
 */
export async function authenticateToken(
  env: Env,
  origin: string,
  rawToken: string,
): Promise<AuthSession | null> {
  // OAuth access tokens are `userId:grantId:secret`. MiAuth tokens are plain
  // base64url, so the colon count is a reliable discriminator. Branching here
  // keeps Misskey requests off the OAuth provider and its KV lookup.
  if (rawToken.split(":").length === 3) {
    const validated = await validateOAuthToken(env, origin, rawToken);
    if (validated == null) return null;
    const auth = await findUserWithActorById(env.DB, validated.userId);
    if (auth == null) return null;
    return {
      user: auth.user,
      actor: auth.actor,
      clientId: validated.clientId,
      scope: validated.scope,
    };
  }

  const tokenHash = await hashToken(rawToken);
  const auth = await findTokenAuthByHash(env.DB, tokenHash);
  const token = auth?.token;
  if (
    auth == null ||
    token == null ||
    token.kind !== "access" ||
    // Only MiAuth tokens may authenticate from D1. Any leftover app token
    // from the pre-KV implementation is not trusted.
    token.app_id != null ||
    token.revoked_at != null
  ) {
    return null;
  }
  const now = Date.now();
  if (token.expires_at != null && token.expires_at <= now) return null;

  const lastUsed =
    token.last_used_at == null ? 0 : Date.parse(token.last_used_at);
  if (now - lastUsed >= TOKEN_TOUCH_INTERVAL_MS) {
    await touchToken(env.DB, token.id, new Date(now).toISOString());
  }

  return {
    user: auth.user,
    actor: auth.actor,
    clientId: null,
    scope: splitScopes(token.scopes),
  };
}

/** OAuth-style authentication from the `Authorization` header. */
export async function authenticateRequest(
  c: Context<AppEnv>,
): Promise<AuthSession | null> {
  const raw = authorizationBearer(c.req.raw);
  if (raw == null) return null;
  return await authenticateToken(c.env, resolveOrigin(c.env, c.req.raw), raw);
}

/**
 * Misskey clients put the token in the JSON `i` field. Accept a Bearer header
 * too so shared tooling can call the same endpoints.
 */
export async function authenticateMisskey(
  c: Context<AppEnv>,
  params: Record<string, unknown>,
): Promise<AuthSession | null> {
  const fromBody = typeof params.i === "string" ? params.i.trim() : "";
  const raw = fromBody !== "" ? fromBody : authorizationBearer(c.req.raw);
  if (raw == null) return null;
  return await authenticateToken(c.env, resolveOrigin(c.env, c.req.raw), raw);
}

function cookieOptions(origin: string) {
  return {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: new URL(origin).protocol === "https:",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

/** Issues a browser session and sets its cookie. */
export async function createLoginSession(
  c: Context<AppEnv>,
  userId: string,
  origin: string,
  now = Date.now(),
): Promise<void> {
  const raw = generateToken();
  await insertLoginSession(c.env.DB, {
    token_hash: await hashToken(raw),
    user_id: userId,
    expires_at: now + SESSION_TTL_MS,
    created_at: new Date(now).toISOString(),
  });
  setCookie(c, SESSION_COOKIE, raw, cookieOptions(origin));
}

/** Returns the browser session's user, expiring stale rows opportunistically. */
export async function currentLoginUser(
  c: Context<AppEnv>,
): Promise<UserRecord | null> {
  const raw = getCookie(c, SESSION_COOKIE);
  if (raw == null || raw === "") return null;

  const tokenHash = await hashToken(raw);
  const session = await findLoginSessionByHash(c.env.DB, tokenHash);
  if (session == null) return null;
  if (session.expires_at <= Date.now()) {
    await deleteLoginSession(c.env.DB, tokenHash);
    return null;
  }
  return await findUserById(c.env.DB, session.user_id);
}

/**
 * WebAuthn configuration and the thin wrapper around
 * `@simplewebauthn/server`.
 *
 * The relying party is derived from the canonical origin, so local
 * development (`http://localhost:8787`) and production use different RP IDs.
 * Passkeys are therefore registered per origin, which is what WebAuthn
 * requires and not an application choice.
 */

export interface RelyingParty {
  rpId: string;
  origin: string;
  rpName: string;
}

export function relyingParty(env: Env, request: Request): RelyingParty {
  const origin = resolveOrigin(env, request);
  const url = new URL(origin);
  return {
    rpId: url.hostname,
    origin: url.origin,
    rpName: env.INSTANCE_NAME?.trim() || "FediFaaS",
  };
}

export async function createRegistrationOptions(
  env: Env,
  request: Request,
  user: UserRecord,
  existing: CredentialRecord[],
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const rp = relyingParty(env, request);
  return await generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpId,
    userID: new Uint8Array(new TextEncoder().encode(user.id)),
    userName: user.username,
    userDisplayName: user.display_name || user.username,
    attestationType: "none",
    excludeCredentials: existing.map((credential) => ({
      id: credential.credential_id,
      transports: splitTransports(credential.transports),
    })),
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "required",
    },
  });
}

export async function createAuthenticationOptions(
  env: Env,
  request: Request,
): Promise<PublicKeyCredentialRequestOptionsJSON> {
  const rp = relyingParty(env, request);
  return await generateAuthenticationOptions({
    rpID: rp.rpId,
    userVerification: "required",
    // Empty means "any discoverable credential". Passkeys are always
    // discoverable, so the user does not type a username.
    allowCredentials: [],
  });
}

export async function verifyRegistration(
  env: Env,
  request: Request,
  response: RegistrationResponseJSON,
  expectedChallenge: string,
) {
  const rp = relyingParty(env, request);
  return await verifyRegistrationResponse({
    response,
    expectedChallenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.rpId,
    requireUserPresence: true,
    requireUserVerification: true,
  });
}

export async function verifyAuthentication(
  env: Env,
  request: Request,
  response: AuthenticationResponseJSON,
  expectedChallenge: string,
  credential: CredentialRecord,
) {
  const rp = relyingParty(env, request);
  return await verifyAuthenticationResponse({
    response,
    expectedChallenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.rpId,
    requireUserVerification: true,
    credential: toWebAuthnCredential(credential),
  });
}

export function toWebAuthnCredential(
  credential: CredentialRecord,
): WebAuthnCredential {
  return {
    id: credential.credential_id,
    publicKey: new Uint8Array(credential.public_key),
    counter: credential.counter,
    transports: splitTransports(
      credential.transports,
    ) as WebAuthnCredential["transports"],
  };
}

export function splitTransports(value: string | null): string[] {
  if (value == null || value === "") return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

export function joinTransports(values: unknown): string | null {
  if (!Array.isArray(values)) return null;
  const transports = values.filter(
    (value): value is string => typeof value === "string" && value !== "",
  );
  return transports.length === 0 ? null : transports.join(",");
}
