import type { AuthenticationResponseJSON } from "@simplewebauthn/server";
import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import {
  startAuthenticationChallenge,
  verifyPasskeyLogin,
} from "../../domain/passkeys.ts";
import { issueAccessToken } from "../../domain/tokens.ts";
import { recordLoginDay } from "../../db/tables/users.ts";
import { MISSKEY_CLIENT_SCOPES } from "../../lib/scopes.ts";
import { createAuthenticationOptions } from "../../lib/webauthn.ts";
import { isRecord, readJsonObject, stringValue } from "../../lib/http.ts";
import type { AppEnv } from "../../types.ts";

/**
 * Misskey-compatible passkey sign-in.
 *
 * The official client never uses the browser `/login` pages: it calls
 * `signin-with-passkey` twice. The first call returns WebAuthn request options
 * and an opaque `context`; the second posts the assertion back with that
 * context. Verification reuses the same challenge table as the consent pages,
 * and a successful sign-in mints a normal MiAuth-style bearer token.
 *
 * Permissions are fixed here instead of negotiated: the official client is a
 * first-party client and needs read, write, follow, and the streaming push
 * scope. There is no password path; passkeys are the only credential.
 */

export const signinRoutes = new Hono<AppEnv>();

signinRoutes.post("/signin-with-passkey", async (c) => {
  const body = (await readJsonObject(c)) ?? {};
  const credential = body.credential;

  if (credential == null) {
    const option = await createAuthenticationOptions(c.env, c.req.raw);
    const context = await startAuthenticationChallenge(
      c.env.DB,
      option.challenge,
      "/",
    );
    return c.json({ option, context });
  }

  const context = stringValue(body, "context");
  if (context == null || !isRecord(credential)) {
    return misskeyError(c, "INVALID_PARAM", "Invalid credential.", 400);
  }

  const result = await verifyPasskeyLogin(c.env, c.req.raw, {
    challengeId: context,
    response: credential as unknown as AuthenticationResponseJSON,
  });
  if (!result.ok) {
    return misskeyError(
      c,
      "AUTHENTICATION_FAILED",
      "Authentication failed.",
      403,
    );
  }

  await recordLoginDay(
    c.env.DB,
    result.user,
    new Date().toISOString().slice(0, 10),
  );
  const token = await issueAccessToken(
    c.env.DB,
    result.user.id,
    MISSKEY_CLIENT_SCOPES,
  );
  return c.json({
    signinResponse: {
      finished: true,
      id: result.user.id,
      i: token,
    },
  });
});
