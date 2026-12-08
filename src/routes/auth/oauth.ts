import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import type { Context } from "hono";

import { findAppByClientId } from "../../db/tables/auth.ts";
import type { UserRecord } from "../../db/tables/users.ts";
import {
  getOAuthAuthorizationError,
  oauthApi,
  oauthServer,
} from "../../lib/oauth.ts";
import { normalizeScopes, splitScopes } from "../../lib/scopes.ts";
import { currentLoginUser } from "../../lib/session.ts";
import { authenticateRequest } from "../../lib/token-auth.ts";
import { parseConsentAction } from "../../lib/consent.ts";
import { readRequestObject, stringValue } from "../../lib/http.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import { renderMessage, renderOAuthConsent } from "../../ui/consent.ts";
import { renderSignInPage } from "../../ui/passkey.ts";

/**
 * OAuth 2.1 Authorization Code + PKCE endpoints.
 *
 * The protocol work (client registry, codes, PKCE, refresh rotation,
 * revocation, metadata) belongs to `@cloudflare/workers-oauth-provider`, which
 * stores state in `OAUTH_KV`. This module keeps only the application-owned
 * parts: the login form, the consent page, and the Mastodon-shaped app
 * registration adapter in `routes/mastodon.ts`.
 */

/** A no-op execution context keeps `app.request()` usable in tests. */
function executionCtx(c: Context<AppEnv>): ExecutionContext {
  try {
    return c.executionCtx as unknown as ExecutionContext;
  } catch {
    return {
      waitUntil() {},
      passThroughOnException() {},
    } as unknown as ExecutionContext;
  }
}

/** Rewrites the request URL to the canonical origin the provider expects. */
function canonicalUrl(c: Context<AppEnv>): URL {
  const origin = resolveOrigin(c.env, c.req.raw);
  const url = new URL(c.req.raw.url);
  return new URL(`${url.pathname}${url.search}`, origin);
}

/**
 * Rebuilds the request against the canonical origin. Bodies are preserved for
 * the token endpoint; the authorization endpoints only read the query string.
 */
function canonicalRequest(c: Context<AppEnv>): Request {
  const url = canonicalUrl(c);
  if (url.origin === new URL(c.req.raw.url).origin) return c.req.raw;
  return new Request(url, c.req.raw);
}

/** The authorization endpoints only read the query, so the body can be dropped. */
function canonicalQueryRequest(c: Context<AppEnv>): Request {
  return new Request(canonicalUrl(c));
}

function errorPage(c: Context<AppEnv>, message: string) {
  return renderMessage(
    c,
    {
      title: "OAuth error",
      message,
      link: { href: "/", label: "Return to the instance" },
    },
    400,
  );
}

/**
 * Copies provider headers (multiple `Set-Cookie` values included) onto the Hono
 * response that is about to be returned.
 */
function applyHeaders(c: Context<AppEnv>, headers: Headers): void {
  for (const [name, value] of headers.entries()) {
    if (name.toLowerCase() === "set-cookie") continue;
    c.header(name, value);
  }
  for (const cookie of headers.getSetCookie()) {
    c.header("set-cookie", cookie, { append: true });
  }
}

function queryString(request: Request): string {
  return new URL(request.url).search;
}

/**
 * Sends the browser back to the client. Private-use URIs such as
 * `urn:ietf:wg:oauth:2.0:oob` cannot be navigated to, so their parameters are
 * shown as text instead.
 */
function redirectOrShow(
  c: Context<AppEnv>,
  redirectTo: string,
  headers: Headers,
  title: string,
  message: string,
) {
  applyHeaders(c, headers);

  const url = new URL(redirectTo);
  if (url.protocol === "http:" || url.protocol === "https:") {
    return c.redirect(redirectTo, 302);
  }

  return renderMessage(c, {
    title,
    message,
    details: [...url.searchParams.entries()],
  });
}

function renderConsent(
  c: Context<AppEnv>,
  appName: string,
  request: AuthRequest,
  handle: string,
  action: string,
  user: UserRecord,
) {
  return renderOAuthConsent(c, {
    appName,
    username: user.username,
    scopes: request.scope,
    action,
    handle,
  });
}

interface NormalizedAuthorization {
  request: AuthRequest;
  appName: string;
}

/**
 * Parses and validates an authorization request, then narrows the scope to
 * what this application registered. The provider already checked the client,
 * redirect URI, response type, and PKCE; the per-app scope allowlist is ours.
 */
async function normalizeAuthorization(
  c: Context<AppEnv>,
): Promise<NormalizedAuthorization | Response> {
  const origin = resolveOrigin(c.env, c.req.raw);
  const api = await oauthApi(c.env, origin);

  let request: AuthRequest;
  try {
    request = await api.parseAuthRequest(canonicalQueryRequest(c));
  } catch (error) {
    const authorizationError = await getOAuthAuthorizationError(error);
    if (authorizationError != null) {
      if (authorizationError.redirectTo != null) {
        return redirectOrShow(
          c,
          authorizationError.redirectTo,
          new Headers(),
          "Authorization error",
          authorizationError.description,
        );
      }
      return errorPage(c, authorizationError.description);
    }
    throw error;
  }

  const app = await findAppByClientId(c.env.DB, request.clientId);
  if (app == null) {
    return errorPage(c, "Unknown client.");
  }

  const registered = splitScopes(app.scopes);
  const allowed = registered.length > 0 ? registered : ["read"];
  const requested =
    request.scope.length === 0
      ? allowed
      : normalizeScopes(request.scope.join(" "));
  const outside =
    requested == null
      ? request.scope
      : requested.filter((item) => !allowed.includes(item));
  if (requested == null || outside.length > 0) {
    return redirectOrShow(
      c,
      authorizationErrorUrl(
        request,
        "invalid_scope",
        "The requested scope was not registered for this application.",
      ),
      new Headers(),
      "Authorization error",
      "The requested scope was not registered for this application.",
    );
  }

  return {
    request: { ...request, scope: requested },
    appName: app.name,
  };
}

/**
 * Builds an error redirect for a request `parseAuthRequest()` already validated,
 * so the redirect URI is safe to use.
 */
function authorizationErrorUrl(
  request: AuthRequest,
  code: string,
  description: string,
): string {
  const url = new URL(request.redirectUri);
  url.searchParams.set("error", code);
  url.searchParams.set("error_description", description);
  if (request.state !== "") url.searchParams.set("state", request.state);
  if (request.issuer != null) url.searchParams.set("iss", request.issuer);
  return url.href;
}

export const oauthRoutes = new Hono<AppEnv>();

oauthRoutes.get("/.well-known/oauth-authorization-server", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const response = await (
    await oauthServer(origin)
  ).fetch(canonicalRequest(c), c.env, executionCtx(c));
  if (!response.ok) return response;

  const metadata = (await response.json()) as Record<string, unknown>;
  return c.json(
    { ...metadata, userinfo_endpoint: `${origin}/oauth/userinfo` },
    200,
    {
      "Cache-Control": "public, max-age=3600",
      "Access-Control-Allow-Origin": "*",
    },
  );
});

oauthRoutes.get("/oauth/authorize", async (c) => {
  const normalized = await normalizeAuthorization(c);
  if (normalized instanceof Response) return normalized;

  const origin = resolveOrigin(c.env, c.req.raw);
  const user = await currentLoginUser(c);
  const action = `/oauth/authorize${queryString(c.req.raw)}`;

  if (user == null) {
    return renderSignInPage(c, normalized.appName, action);
  }

  const consent = await (
    await oauthApi(c.env, origin)
  ).beginConsent(normalized.request);
  applyHeaders(c, consent.headers);
  return renderConsent(
    c,
    normalized.appName,
    normalized.request,
    consent.handle,
    action,
    user,
  );
});

oauthRoutes.post("/oauth/authorize", async (c) => {
  const values = await readRequestObject(c);
  const action = parseConsentAction(values);
  const formAction = `/oauth/authorize${queryString(c.req.raw)}`;
  const origin = resolveOrigin(c.env, c.req.raw);

  const user = await currentLoginUser(c);
  if (user == null) {
    // Send the browser back through GET, which renders the passkey page.
    return c.redirect(formAction, 303);
  }

  if (action == null) return errorPage(c, "Invalid consent action.");

  const handle = stringValue(values, "handle");
  if (handle == null) {
    return errorPage(c, "This authorization request is missing its handle.");
  }

  const api = await oauthApi(c.env, origin);
  try {
    if (action === "deny") {
      const denied = await api.denyConsent(c.req.raw, handle, {
        description: "The resource owner denied the request.",
      });
      return redirectOrShow(
        c,
        denied.redirectTo,
        denied.headers,
        "Access denied",
        "Authorization was denied.",
      );
    }

    const approved = await api.approveConsent(c.req.raw, handle);
    const { redirectTo } = await api.completeAuthorization({
      request: approved.request,
      userId: user.id,
      metadata: { clientId: approved.request.clientId },
      scope: approved.request.scope,
      props: { userId: user.id },
      revokeExistingGrants: false,
    });
    return redirectOrShow(
      c,
      redirectTo,
      approved.headers,
      "Authorization code",
      "Copy this code back into the client.",
    );
  } catch (error) {
    const authorizationError = await getOAuthAuthorizationError(error);
    if (authorizationError != null) {
      return errorPage(c, authorizationError.description);
    }
    throw error;
  }
});

/**
 * Converts the provider's token response to Mastodon's shape: capitalized
 * `Bearer`, a `created_at` timestamp, and no `expires_in` (tokens are
 * effectively permanent). Revocation also posts to the token endpoint and
 * returns an empty body, which passes through untouched.
 */
async function tokenResponse(response: Response): Promise<Response> {
  if (!response.ok) return response;

  const text = await response.text();
  if (text === "") {
    return new Response(null, {
      status: response.status,
      headers: response.headers,
    });
  }

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return new Response(text, {
      status: response.status,
      headers: response.headers,
    });
  }
  if (stringValue(body, "access_token") == null) {
    return Response.json(body, {
      status: response.status,
      headers: response.headers,
    });
  }

  const headers = new Headers(response.headers);
  headers.delete("content-length");
  const payload: Record<string, unknown> = {
    ...body,
    token_type: "Bearer",
    created_at: Math.floor(Date.now() / 1000),
  };
  delete payload.expires_in;
  return Response.json(payload, { status: response.status, headers });
}

/**
 * Mastodon clients post JSON to the token endpoint (Rails parses both shapes),
 * while `@cloudflare/workers-oauth-provider` accepts only form encoding.
 * Rewrite a JSON body into `application/x-www-form-urlencoded`.
 */
async function formEncodedRequest(request: Request): Promise<Request> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) return request;

  const parsed = (await request.json().catch(() => null)) as unknown;
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return request;
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(parsed)) {
    if (value == null) continue;
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item));
    } else {
      params.set(key, String(value));
    }
  }

  const headers = new Headers(request.headers);
  headers.set("content-type", "application/x-www-form-urlencoded");
  return new Request(request.url, {
    method: request.method,
    headers,
    body: params.toString(),
  });
}

async function handleTokenRequest(c: Context<AppEnv>): Promise<Response> {
  const origin = resolveOrigin(c.env, c.req.raw);
  const response = await (
    await oauthServer(origin)
  ).fetch(
    await formEncodedRequest(canonicalRequest(c)),
    c.env,
    executionCtx(c),
  );
  return await tokenResponse(response);
}

oauthRoutes.post("/oauth/token", handleTokenRequest);
oauthRoutes.options("/oauth/token", handleTokenRequest);

oauthRoutes.post("/oauth/revoke", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const url = canonicalUrl(c);
  url.pathname = "/oauth/token";
  const response = await (
    await oauthServer(origin)
  ).fetch(
    await formEncodedRequest(new Request(url, c.req.raw)),
    c.env,
    executionCtx(c),
  );
  // RFC 7009 requires 200 even for unknown tokens; the provider owns that.
  return response;
});

async function userinfo(c: Context<AppEnv>) {
  const session = await authenticateRequest(c);
  if (session == null) {
    c.header("WWW-Authenticate", 'Bearer error="invalid_token"');
    return c.json({ error: "invalid_token" }, 401);
  }

  const origin = resolveOrigin(c.env, c.req.raw);
  const user = session.user;
  return c.json({
    sub: user.id,
    name: user.display_name || user.username,
    preferred_username: user.username,
    profile: `${origin}/@${encodeURIComponent(user.username)}`,
    picture: "",
  });
}

oauthRoutes.get("/oauth/userinfo", userinfo);
oauthRoutes.post("/oauth/userinfo", userinfo);

// Keep unknown `/oauth/*` paths in JSON so OAuth clients never receive an
// ActivityPub response.
oauthRoutes.all("/oauth", (c) => c.json({ error: "not_found" }, 404));
oauthRoutes.all("/oauth/*", (c) => c.json({ error: "not_found" }, 404));
