import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { app } from "../../src/app.ts";
import type { Env } from "../../src/env.ts";
import { base64UrlEncode, sha256Bytes } from "../../src/lib/crypto.ts";
import { resetDb, resetOAuthKv, TEST_ORIGIN } from "../helpers/db.ts";
import { createActorKeyJwks } from "../helpers/actor-keys.ts";
import {
  assertionResponse,
  createTestPasskey,
  registrationResponse,
  type TestPasskey,
} from "../helpers/webauthn.ts";

const RP_ID = "localhost";
const REDIRECT_URI = `${TEST_ORIGIN}/callback`;
const OOB_URI = "urn:ietf:wg:oauth:2.0:oob";
const VERIFIER = "test-code-verifier-0123456789-abcdefghijklmnop";

interface AppCredentials {
  id: string;
  client_id: string;
  client_secret: string;
  name: string;
  redirect_uri: string;
  redirect_uris: string[];
  scopes: string;
}

interface TokenPair {
  access_token: string;
  refresh_token: string;
  token_type: string;
  scope: string;
  created_at: number;
}

async function request(
  path: string,
  init: RequestInit = {},
  customEnv: Env = env,
): Promise<Response> {
  const url = path.startsWith("/") ? `${TEST_ORIGIN}${path}` : path;
  return await app.request(url, init, customEnv);
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

function jsonInit(value: unknown, cookie?: string): RequestInit {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie != null) headers.set("cookie", cookie);
  return { method: "POST", headers, body: JSON.stringify(value) };
}

function formInit(
  values: Record<string, string>,
  cookie?: string,
): RequestInit {
  const headers = new Headers({
    "content-type": "application/x-www-form-urlencoded",
    origin: TEST_ORIGIN,
  });
  if (cookie != null) headers.set("cookie", cookie);
  return {
    method: "POST",
    headers,
    body: new URLSearchParams(values).toString(),
  };
}

function cookiesOf(response: Response): string {
  const cookies = response.headers.getSetCookie();
  if (cookies.length === 0) throw new Error("expected a Set-Cookie header");
  return cookies.map((cookie) => cookie.split(";")[0]!).join("; ");
}

/** Adds cookies set by a response to the cookie header of the next request. */
function mergeCookies(cookie: string, response: Response): string {
  const added = response.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0]!);
  return [cookie, ...added].filter((entry) => entry !== "").join("; ");
}

function hiddenValue(html: string, name: string): string {
  const match = html.match(new RegExp(`name="${name}" value="([^"]+)"`));
  if (match == null) throw new Error(`missing hidden field ${name}`);
  return match[1]!;
}

interface OptionId {
  id: string;
  options: { challenge: string };
}

/** Registers `passkey` for a user through the operator endpoints. */
async function registerPasskey(
  username = "alice",
  name = "Test passkey",
  key: TestPasskey = passkey,
  customEnv: Env = env,
  invitationCode?: string,
): Promise<Response> {
  const optionsResponse = await request(
    "/login/register/options",
    jsonInit({ username, name, invitationCode }),
    customEnv,
  );
  expect(optionsResponse.status).toBe(200);
  const { id, options } = await json<OptionId>(optionsResponse);
  const response = await registrationResponse(key, {
    challenge: options.challenge,
    origin: TEST_ORIGIN,
  });
  const keys = await createActorKeyJwks();
  const verify = await request(
    "/login/register/verify",
    jsonInit({ id, response, name, keys, invitationCode }),
    customEnv,
  );
  if (verify.ok) {
    const body = (await verify.clone().json()) as {
      user: { id: string; username: string };
    };
    alice = { id: body.user.id, username: body.user.username };
  }
  return verify;
}

async function seedInvitation(
  code: string,
  expiresAt: string | null = null,
): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO invitations (id, code, created_at, expires_at) VALUES (?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), code, new Date().toISOString(), expiresAt)
    .run();
}

/** Runs the passkey sign-in flow and returns the session cookie. */
async function signIn(returnTo = "/"): Promise<string> {
  const optionsResponse = await request(
    "/login/options",
    jsonInit({ return_to: returnTo }),
  );
  expect(optionsResponse.status).toBe(200);
  const { id, options } = await json<OptionId>(optionsResponse);
  const response = await assertionResponse(passkey, {
    challenge: options.challenge,
    origin: TEST_ORIGIN,
  });
  const verify = await request("/login/verify", jsonInit({ id, response }));
  expect(verify.status).toBe(200);
  const body = await json<{ ok: boolean; redirect: string }>(verify);
  expect(body.ok).toBe(true);
  expect(body.redirect).toBe(returnTo);
  return cookiesOf(verify);
}

async function registerApp({
  clientName = "Test client",
  redirectUri = REDIRECT_URI,
  scopes = "read write follow",
}: {
  clientName?: string;
  redirectUri?: string;
  scopes?: string;
} = {}): Promise<AppCredentials> {
  const response = await request(
    "/api/v1/apps",
    formInit({
      client_name: clientName,
      redirect_uris: redirectUri,
      scopes,
      website: "https://client.example",
    }),
  );
  expect(response.status).toBe(200);
  return await json<AppCredentials>(response);
}

interface AuthorizeFields extends Record<string, string> {
  response_type: string;
  client_id: string;
  redirect_uri: string;
  scope: string;
  state: string;
  code_challenge: string;
  code_challenge_method: string;
}

async function authorizeFields(
  appCredentials: AppCredentials,
  state = "state-1",
): Promise<AuthorizeFields> {
  const challenge = base64UrlEncode(await sha256Bytes(VERIFIER));
  return {
    response_type: "code",
    client_id: appCredentials.client_id,
    redirect_uri: REDIRECT_URI,
    scope: "read write",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  };
}

function authorizePath(fields: AuthorizeFields): string {
  return `/oauth/authorize?${new URLSearchParams(fields).toString()}`;
}

interface SignedIn {
  cookie: string;
  handle: string;
}

async function openConsent(
  fields: AuthorizeFields,
  expectedName = "Test client",
): Promise<SignedIn> {
  const sessionCookie = await signIn(authorizePath(fields));
  const response = await request(authorizePath(fields), {
    headers: { cookie: sessionCookie },
  });
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain(`Authorize ${expectedName}`);
  return {
    cookie: mergeCookies(sessionCookie, response),
    handle: hiddenValue(html, "handle"),
  };
}

async function authorize(
  fields: AuthorizeFields,
  cookie: string,
  handle: string,
): Promise<string> {
  const response = await request(
    authorizePath(fields),
    formInit({ action: "allow", handle }, cookie),
  );
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "");
  expect(location.origin).toBe(TEST_ORIGIN);
  expect(location.pathname).toBe("/callback");
  expect(location.searchParams.get("state")).toBe(fields.state);
  const code = location.searchParams.get("code");
  if (code == null) throw new Error("expected an authorization code");
  return code;
}

async function exchangeCode(
  credentials: AppCredentials,
  code: string,
  verifier = VERIFIER,
  redirectUri = REDIRECT_URI,
): Promise<Response> {
  return await request(
    "/oauth/token",
    formInit({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: credentials.client_id,
      client_secret: credentials.client_secret,
      code_verifier: verifier,
    }),
  );
}

async function obtainTokens(credentials: AppCredentials): Promise<TokenPair> {
  const fields = await authorizeFields(credentials);
  const signed = await openConsent(fields);
  const code = await authorize(fields, signed.cookie, signed.handle);
  const response = await exchangeCode(credentials, code);
  expect(response.status).toBe(200);
  return await json<TokenPair>(response);
}

function bearer(token: string): HeadersInit {
  return { authorization: `Bearer ${token}` };
}

let alice: { id: string; username: string };
let passkey: TestPasskey;

beforeEach(async () => {
  await resetDb(env.DB);
  await resetOAuthKv(env.OAUTH_KV);
  passkey = await createTestPasskey(RP_ID);
});

describe("OAuth app registration", () => {
  it("exposes authorization server metadata", async () => {
    const response = await request("/.well-known/oauth-authorization-server");
    expect(response.status).toBe(200);
    const metadata = await json<Record<string, unknown>>(response);
    expect(metadata.issuer).toBe(TEST_ORIGIN);
    expect(metadata.authorization_endpoint).toBe(
      `${TEST_ORIGIN}/oauth/authorize`,
    );
    expect(metadata.token_endpoint).toBe(`${TEST_ORIGIN}/oauth/token`);
    expect(metadata.code_challenge_methods_supported).toEqual(["S256"]);
    expect(metadata.scopes_supported).toContain("read");
    expect(metadata.scopes_supported).toContain("admin:write");
  });

  it("registers an app and verifies its credentials", async () => {
    const credentials = await registerApp();
    expect(credentials.client_id).not.toBe("");
    expect(credentials.client_secret).not.toBe("");
    expect(credentials.redirect_uris).toEqual([REDIRECT_URI]);

    const basic = btoa(`${credentials.client_id}:${credentials.client_secret}`);
    const response = await request("/api/v1/apps/verify_credentials", {
      headers: { authorization: `Basic ${basic}` },
    });
    expect(response.status).toBe(200);
    const verified = await json<Record<string, unknown>>(response);
    expect(verified.client_id).toBe(credentials.client_id);
    expect(verified).not.toHaveProperty("client_secret");
  });

  it("rejects a relative redirect URI with 422", async () => {
    const response = await request(
      "/api/v1/apps",
      formInit({
        client_name: "Bad client",
        redirect_uris: "/relative",
        scopes: "read",
      }),
    );
    expect(response.status).toBe(422);
    expect(await json(response)).toEqual({
      error: "redirect_uris must be absolute URIs",
    });
  });

  it("rejects an unsupported scope with 422", async () => {
    const response = await request(
      "/api/v1/apps",
      formInit({
        client_name: "Bad client",
        redirect_uris: REDIRECT_URI,
        scopes: "read write bogus",
      }),
    );
    expect(response.status).toBe(422);
    expect(await json(response)).toEqual({ error: "unsupported scope" });
  });

  it("rejects an unregistered redirect URI without redirecting", async () => {
    const credentials = await registerApp();
    const fields = await authorizeFields(credentials);
    const response = await request(
      `/oauth/authorize?${new URLSearchParams({
        ...fields,
        redirect_uri: "http://evil.example/callback",
      }).toString()}`,
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("location")).toBeNull();
  });
});

describe("OAuth authorization code", () => {
  it("accepts a JSON token request", async () => {
    // Mastodon clients (Elk, Misskey v11 forks) post JSON, not form encoding.
    expect((await registerPasskey()).status).toBe(200);
    const credentials = await registerApp();
    const fields = await authorizeFields(credentials);
    const signed = await openConsent(fields);
    const code = await authorize(fields, signed.cookie, signed.handle);

    const response = await request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT_URI,
        client_id: credentials.client_id,
        client_secret: credentials.client_secret,
        code_verifier: VERIFIER,
      }),
    });

    expect(response.status).toBe(200);
    const tokens = await json<TokenPair>(response);
    expect(tokens.access_token).not.toBe("");
    expect(tokens.token_type).toBe("Bearer");
  });

  it("issues tokens, verifies the account, and revokes the token", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const credentials = await registerApp();
    const tokens = await obtainTokens(credentials);
    expect(tokens.token_type).toBe("Bearer");
    expect(tokens.scope).toBe("read write");
    expect(tokens.access_token).not.toBe(tokens.refresh_token);

    const verify = await request("/api/v1/accounts/verify_credentials", {
      headers: bearer(tokens.access_token),
    });
    expect(verify.status).toBe(200);
    const account = await json<{ id: string; username: string }>(verify);
    expect(account.id).toBe(alice.id);
    expect(account.username).toBe("alice");

    const userinfo = await request("/oauth/userinfo", {
      headers: bearer(tokens.access_token),
    });
    expect(userinfo.status).toBe(200);
    const profile = await json<{ sub: string; preferred_username: string }>(
      userinfo,
    );
    expect(profile.sub).toBe(alice.id);
    expect(profile.preferred_username).toBe("alice");

    const revoke = await request(
      "/oauth/revoke",
      formInit({
        token: tokens.access_token,
        client_id: credentials.client_id,
        client_secret: credentials.client_secret,
      }),
    );
    expect(revoke.status).toBe(200);

    const afterRevoke = await request("/api/v1/accounts/verify_credentials", {
      headers: bearer(tokens.access_token),
    });
    expect(afterRevoke.status).toBe(401);
  });

  it("shows the code for a private-use redirect URI", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const credentials = await registerApp({
      clientName: "OOB client",
      redirectUri: OOB_URI,
      scopes: "read",
    });
    const fields: AuthorizeFields = {
      ...(await authorizeFields(credentials)),
      redirect_uri: OOB_URI,
      scope: "read",
    };
    const signed = await openConsent(fields, "OOB client");

    const response = await request(
      authorizePath(fields),
      formInit({ action: "allow", handle: signed.handle }, signed.cookie),
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    const match = html.match(/<strong>code<\/strong>: <code>([^<]+)<\/code>/);
    if (match == null)
      throw new Error("expected a displayed authorization code");

    const tokens = await exchangeCode(
      credentials,
      match[1]!,
      VERIFIER,
      OOB_URI,
    );
    expect(tokens.status).toBe(200);
  });

  it("rejects a wrong PKCE verifier and a reused code", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const credentials = await registerApp();
    const fields = await authorizeFields(credentials);
    const signed = await openConsent(fields);
    const code = await authorize(fields, signed.cookie, signed.handle);

    const wrong = await exchangeCode(credentials, code, "wrong-verifier");
    expect(wrong.status).toBe(400);
    expect(await json<{ error: string }>(wrong)).toMatchObject({
      error: "invalid_grant",
    });

    const first = await exchangeCode(credentials, code);
    expect(first.status).toBe(200);

    const reused = await exchangeCode(credentials, code);
    expect(reused.status).toBe(400);
    expect(await json<{ error: string }>(reused)).toMatchObject({
      error: "invalid_grant",
    });
  });

  it("rotates the refresh token and rejects the old one", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const credentials = await registerApp();
    const tokens = await obtainTokens(credentials);

    const refreshed = await request(
      "/oauth/token",
      formInit({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: credentials.client_id,
        client_secret: credentials.client_secret,
      }),
    );
    expect(refreshed.status).toBe(200);
    const next = await json<TokenPair>(refreshed);
    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.refresh_token).not.toBe(tokens.refresh_token);

    const verify = await request("/api/v1/accounts/verify_credentials", {
      headers: bearer(next.access_token),
    });
    expect(verify.status).toBe(200);

    // Using the new refresh token retires the previous one.
    const second = await request(
      "/oauth/token",
      formInit({
        grant_type: "refresh_token",
        refresh_token: next.refresh_token,
        client_id: credentials.client_id,
        client_secret: credentials.client_secret,
      }),
    );
    expect(second.status).toBe(200);

    const reuse = await request(
      "/oauth/token",
      formInit({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
        client_id: credentials.client_id,
        client_secret: credentials.client_secret,
      }),
    );
    expect(reuse.status).toBe(400);
    expect(await json<{ error: string }>(reuse)).toMatchObject({
      error: "invalid_grant",
    });
  });

  it("requires a passkey sign-in before showing consent", async () => {
    const credentials = await registerApp();
    const fields = await authorizeFields(credentials);

    const get = await request(authorizePath(fields));
    expect(get.status).toBe(200);
    expect(await get.text()).toContain("Sign in with a passkey");

    const post = await request(
      authorizePath(fields),
      formInit({ action: "allow", handle: "ignored" }),
    );
    expect(post.status).toBe(303);
    expect(post.headers.get("location")).toBe(authorizePath(fields));
  });
});

describe("passkey registration", () => {
  it("serves the registration page without a token", async () => {
    const page = await request("/login");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Register a passkey");
  });

  it("registers a passkey", async () => {
    const created = await registerPasskey("alice", "MacBook");
    expect(created.status).toBe(200);
  });

  it("refuses a username that already has a passkey", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const duplicate = await request(
      "/login/register/options",
      jsonInit({ username: "alice" }),
    );
    expect(duplicate.status).toBe(409);
  });

  it("creates the account only after verification", async () => {
    const optionsResponse = await request(
      "/login/register/options",
      jsonInit({ username: "alice" }),
    );
    expect(optionsResponse.status).toBe(200);

    const available = await request(
      "/api/username/available",
      jsonInit({ username: "alice" }),
    );
    expect(await json(available)).toEqual({ available: true });
  });

  it("rejects invalid actor keys without creating the account", async () => {
    const optionsResponse = await request(
      "/login/register/options",
      jsonInit({ username: "alice" }),
    );
    const { id, options } = await json<OptionId>(optionsResponse);
    const response = await registrationResponse(passkey, {
      challenge: options.challenge,
      origin: TEST_ORIGIN,
    });
    const verify = await request(
      "/login/register/verify",
      jsonInit({ id, response, keys: { rsa: {}, ed25519: {} } }),
    );
    expect(verify.status).toBe(400);

    const available = await request(
      "/api/username/available",
      jsonInit({ username: "alice" }),
    );
    expect(await json(available)).toEqual({ available: true });
  });

  it("reports a missing USER_KEK without creating the account", async () => {
    const optionsResponse = await request(
      "/login/register/options",
      jsonInit({ username: "alice" }),
    );
    const { id, options } = await json<OptionId>(optionsResponse);
    const response = await registrationResponse(passkey, {
      challenge: options.challenge,
      origin: TEST_ORIGIN,
    });
    const keys = await createActorKeyJwks();
    const noKek: Env = { ...env, USER_KEK: undefined };
    const verify = await request(
      "/login/register/verify",
      jsonInit({ id, response, keys }),
      noKek,
    );
    expect(verify.status).toBe(503);

    const available = await request(
      "/api/username/available",
      jsonInit({ username: "alice" }),
    );
    expect(await json(available)).toEqual({ available: true });
  });
});

describe("invite-only registration", () => {
  const closed = (): Env => ({ ...env, OPEN_REGISTRATIONS: "false" });

  it("shows the invitation field when registration is closed", async () => {
    const page = await request("/login", {}, closed());
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Invitation code");
  });

  it("requires an invitation code when registration is closed", async () => {
    const response = await request(
      "/login/register/options",
      jsonInit({ username: "bob" }),
      closed(),
    );
    expect(response.status).toBe(403);
    expect(await json(response)).toEqual({
      error: "invitation code is required",
    });
  });

  it("rejects an invalid or expired invitation code", async () => {
    const invalid = await request(
      "/login/register/options",
      jsonInit({ username: "bob", invitationCode: "nope" }),
      closed(),
    );
    expect(invalid.status).toBe(403);

    await seedInvitation(
      "expired-code",
      new Date(Date.now() - 1_000).toISOString(),
    );
    const expired = await request(
      "/login/register/options",
      jsonInit({ username: "bob", invitationCode: "expired-code" }),
      closed(),
    );
    expect(expired.status).toBe(403);
  });

  it("registers once with a valid invitation code", async () => {
    await seedInvitation("valid-invite");
    const created = await registerPasskey(
      "bob",
      "Bob",
      passkey,
      closed(),
      "valid-invite",
    );
    expect(created.status).toBe(200);
    const used = await env.DB.prepare(
      "SELECT used_by_id, used_at FROM invitations WHERE code = ?",
    )
      .bind("valid-invite")
      .first<{ used_by_id: string | null; used_at: string | null }>();
    expect(used?.used_by_id).toBe(alice.id);
    expect(used?.used_at).not.toBeNull();

    const reused = await request(
      "/login/register/options",
      jsonInit({ username: "carol", invitationCode: "valid-invite" }),
      closed(),
    );
    expect(reused.status).toBe(403);
  });
});

describe("passkey sign-in", () => {
  it("reports that no passkey is registered", async () => {
    const response = await request("/login/options", jsonInit({}));
    expect(response.status).toBe(409);
    expect(await json<{ error: string }>(response)).toMatchObject({
      error: expect.stringContaining("No passkey"),
    });
  });

  it("sets a session cookie and respects the return path", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const cookie = await signIn("/oauth/authorize?x=1");
    expect(cookie).toContain("milight_session=");
  });

  it("reports the canonical origin for the related-origin fallback", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const response = await request("/login/options", jsonInit({}));
    expect(await json<{ instanceOrigin: string }>(response)).toMatchObject({
      instanceOrigin: TEST_ORIGIN,
    });
  });

  it("sanitizes an absolute return path", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const optionsResponse = await request(
      "/login/options",
      jsonInit({ return_to: "//evil.example/" }),
    );
    const { id, options } = await json<OptionId>(optionsResponse);
    const response = await assertionResponse(passkey, {
      challenge: options.challenge,
      origin: TEST_ORIGIN,
    });
    const verify = await request("/login/verify", jsonInit({ id, response }));
    expect(verify.status).toBe(200);
    expect(await json<{ redirect: string }>(verify)).toMatchObject({
      redirect: "/",
    });
  });

  it("consumes the challenge exactly once", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const optionsResponse = await request("/login/options", jsonInit({}));
    const { id, options } = await json<OptionId>(optionsResponse);
    const response = await assertionResponse(passkey, {
      challenge: options.challenge,
      origin: TEST_ORIGIN,
    });

    const first = await request("/login/verify", jsonInit({ id, response }));
    expect(first.status).toBe(200);

    const second = await request("/login/verify", jsonInit({ id, response }));
    expect(second.status).toBe(400);
  });

  it("rejects an unknown credential", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const stranger = await createTestPasskey(RP_ID);
    const optionsResponse = await request("/login/options", jsonInit({}));
    const { id, options } = await json<OptionId>(optionsResponse);
    const response = await assertionResponse(stranger, {
      challenge: options.challenge,
      origin: TEST_ORIGIN,
    });
    const verify = await request("/login/verify", jsonInit({ id, response }));
    expect(verify.status).toBe(401);
    expect(await json(verify)).toEqual({ error: "Sign-in failed." });
  });

  it("supports the official client's signin-with-passkey flow", async () => {
    expect((await registerPasskey()).status).toBe(200);

    const init = await request("/api/signin-with-passkey", jsonInit({}));
    expect(init.status).toBe(200);
    const { option, context } = await json<{
      option: { challenge: string };
      context: string;
    }>(init);

    const credential = await assertionResponse(passkey, {
      challenge: option.challenge,
      origin: TEST_ORIGIN,
    });
    const verify = await request(
      "/api/signin-with-passkey",
      jsonInit({ credential, context }),
    );
    expect(verify.status).toBe(200);
    const body = await json<{
      signinResponse: { finished: boolean; id: string; i: string };
    }>(verify);
    expect(body.signinResponse).toMatchObject({
      finished: true,
      id: alice.id,
    });

    const me = await request("/api/i", jsonInit({ i: body.signinResponse.i }));
    expect(me.status).toBe(200);
    expect(await json<{ id: string }>(me)).toMatchObject({ id: alice.id });
  });

  it("rejects a replayed signin-with-passkey context", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const init = await request("/api/signin-with-passkey", jsonInit({}));
    const { option, context } = await json<{
      option: { challenge: string };
      context: string;
    }>(init);
    const credential = await assertionResponse(passkey, {
      challenge: option.challenge,
      origin: TEST_ORIGIN,
    });
    const body = jsonInit({ credential, context });
    expect((await request("/api/signin-with-passkey", body)).status).toBe(200);
    expect((await request("/api/signin-with-passkey", body)).status).toBe(403);
  });
});

describe("related origin requests", () => {
  const CUSTOM_RP_ID = "milight.example.com";
  const CUSTOM_ORIGIN = `https://${CUSTOM_RP_ID}`;
  const WORKERS_DEV = "https://milight.example.workers.dev";

  /** Binds the custom-domain RP over the real D1/KV bindings. */
  function rorEnv(allowedOrigins: string[]): Env {
    return {
      ...env,
      INSTANCE_ORIGIN: CUSTOM_ORIGIN,
      PASSKEY_RP_ID: CUSTOM_RP_ID,
      PASSKEY_ALLOWED_ORIGINS: JSON.stringify(allowedOrigins),
    } as Env;
  }

  /** Registers a passkey from `baseUrl` with the custom-domain RP. */
  async function registerAt(
    baseUrl: string,
    key: TestPasskey,
    customEnv: Env,
  ): Promise<Response> {
    const optionsResponse = await app.request(
      `${baseUrl}/login/register/options`,
      jsonInit({ username: "bob", name: "ROR passkey" }),
      customEnv,
    );
    expect(optionsResponse.status).toBe(200);
    const { id, options } = await json<OptionId>(optionsResponse);
    const keys = await createActorKeyJwks();
    const response = await registrationResponse(key, {
      challenge: options.challenge,
      origin: baseUrl,
    });
    return await app.request(
      `${baseUrl}/login/register/verify`,
      jsonInit({ id, response, name: "ROR passkey", keys }),
      customEnv,
    );
  }

  it("publishes related origins only at the RP ID origin", async () => {
    const ror = rorEnv([CUSTOM_ORIGIN, WORKERS_DEV]);

    const atRpId = await app.request(
      `${CUSTOM_ORIGIN}/.well-known/webauthn`,
      {},
      ror,
    );
    expect(atRpId.status).toBe(200);
    expect(atRpId.headers.get("content-type")).toBe("application/json");
    expect(await json(atRpId)).toEqual({ origins: [WORKERS_DEV] });

    const elsewhere = await app.request(
      `${WORKERS_DEV}/.well-known/webauthn`,
      {},
      ror,
    );
    expect(elsewhere.status).toBe(404);
  });

  it("hides origins that the RP ID already covers", async () => {
    // A separate host keeps this out of the cache entry the previous test
    // created for the same well-known URL.
    const rpId = "covered.example.com";
    const origin = `https://${rpId}`;
    const ror = {
      ...env,
      INSTANCE_ORIGIN: origin,
      PASSKEY_RP_ID: rpId,
      PASSKEY_ALLOWED_ORIGINS: JSON.stringify([origin, `https://app.${rpId}`]),
    } as Env;
    const response = await app.request(
      `${origin}/.well-known/webauthn`,
      {},
      ror,
    );
    expect(response.status).toBe(404);
  });

  it("verifies a ceremony from a related origin", async () => {
    const ror = rorEnv([CUSTOM_ORIGIN, WORKERS_DEV]);
    const key = await createTestPasskey(CUSTOM_RP_ID);
    expect((await registerAt(CUSTOM_ORIGIN, key, ror)).status).toBe(200);

    const optionsResponse = await app.request(
      `${WORKERS_DEV}/login/options`,
      jsonInit({}),
      ror,
    );
    expect(optionsResponse.status).toBe(200);
    const { id, options, instanceOrigin } = await json<{
      id: string;
      options: { challenge: string; rpId: string };
      instanceOrigin: string;
    }>(optionsResponse);
    expect(options.rpId).toBe(CUSTOM_RP_ID);
    expect(instanceOrigin).toBe(CUSTOM_ORIGIN);

    const response = await assertionResponse(key, {
      challenge: options.challenge,
      origin: WORKERS_DEV,
    });
    const verify = await app.request(
      `${WORKERS_DEV}/login/verify`,
      jsonInit({ id, response }),
      ror,
    );
    expect(verify.status).toBe(200);
  });

  it("rejects a ceremony from an origin that is not allowed", async () => {
    const ror = rorEnv([CUSTOM_ORIGIN, WORKERS_DEV]);
    const key = await createTestPasskey(CUSTOM_RP_ID);
    expect((await registerAt(CUSTOM_ORIGIN, key, ror)).status).toBe(200);

    const optionsResponse = await app.request(
      `${CUSTOM_ORIGIN}/login/options`,
      jsonInit({}),
      ror,
    );
    const { id, options } = await json<OptionId>(optionsResponse);
    const response = await assertionResponse(key, {
      challenge: options.challenge,
      origin: "https://evil.example",
    });
    const verify = await app.request(
      `${CUSTOM_ORIGIN}/login/verify`,
      jsonInit({ id, response }),
      ror,
    );
    expect(verify.status).toBe(401);
  });
});

describe("MiAuth", () => {
  const sessionQuery = new URLSearchParams({
    name: "Misskey client",
    callback: `${TEST_ORIGIN}/miauth-callback`,
    permission: "read,write",
  }).toString();

  async function startSession(session: string): Promise<string> {
    const response = await request(`/miauth/${session}?${sessionQuery}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Sign in with a passkey");

    const cookie = await signIn(`/miauth/${session}?${sessionQuery}`);
    const consent = await request(`/miauth/${session}`, {
      headers: { cookie },
    });
    expect(consent.status).toBe(200);
    expect(await consent.text()).toContain("Authorize Misskey client");

    const approve = await request(
      `/miauth/${session}`,
      formInit({ action: "allow" }, cookie),
    );
    expect(approve.status).toBe(302);
    const callback = new URL(approve.headers.get("location") ?? "");
    expect(callback.searchParams.get("session")).toBe(session);
    return cookie;
  }

  it("returns a token exactly once after approval", async () => {
    expect((await registerPasskey()).status).toBe(200);
    await startSession("session-one");

    const first = await request("/api/miauth/session-one/check", {
      method: "POST",
    });
    expect(first.status).toBe(200);
    const issued = await json<{
      ok: boolean;
      token: string;
      user: { id: string; username: string };
    }>(first);
    expect(issued.ok).toBe(true);
    expect(issued.user.id).toBe(alice.id);
    expect(issued.token).not.toBe("");

    const second = await request("/api/miauth/session-one/check", {
      method: "POST",
    });
    expect(second.status).toBe(404);
    expect(await json<{ error: { code: string } }>(second)).toMatchObject({
      error: { code: "NO_SUCH_SESSION" },
    });

    // The MiAuth token authenticates Misskey calls through the `i` field.
    const me = await request("/api/i", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ i: issued.token }),
    });
    expect(me.status).toBe(200);
    const meBody = await json<{
      id: string;
      username: string;
      isAdmin: boolean;
    }>(me);
    expect(meBody.id).toBe(alice.id);
    expect(meBody.isAdmin).toBe(false);
  });

  it("reports ok=false before approval", async () => {
    await request("/miauth/session-pending?name=Pending&permission=read");
    const response = await request("/api/miauth/session-pending/check", {
      method: "POST",
    });
    expect(response.status).toBe(200);
    expect(await json<{ ok: boolean }>(response)).toEqual({ ok: false });
  });

  it("returns 404 for an unknown or expired session", async () => {
    const unknown = await request("/api/miauth/does-not-exist/check", {
      method: "POST",
    });
    expect(unknown.status).toBe(404);
    expect(await json<{ error: { code: string } }>(unknown)).toMatchObject({
      error: { code: "NO_SUCH_SESSION" },
    });
  });
});

describe("Misskey authentication", () => {
  it("accepts the token in the i field and as a Bearer header", async () => {
    expect((await registerPasskey()).status).toBe(200);
    const credentials = await registerApp();
    const tokens = await obtainTokens(credentials);

    const withBody = await request("/api/i", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ i: tokens.access_token }),
    });
    expect(withBody.status).toBe(200);
    expect(await json<{ username: string }>(withBody)).toMatchObject({
      username: "alice",
    });

    const withBearer = await request("/api/i", {
      method: "POST",
      headers: bearer(tokens.access_token),
    });
    expect(withBearer.status).toBe(200);
    expect(await json<{ id: string }>(withBearer)).toMatchObject({
      id: alice.id,
    });
  });

  it("rejects a request without a token", async () => {
    const response = await request("/api/i", { method: "POST" });
    expect(response.status).toBe(401);
    expect(await json<{ error: { code: string } }>(response)).toMatchObject({
      error: { code: "CREDENTIAL_REQUIRED" },
    });
  });
});
