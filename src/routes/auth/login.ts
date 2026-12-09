import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Hono } from "hono";
import type { Context } from "hono";

import {
  loginJson,
  passkeyOptionsSchema,
  passkeyRegistrationSchema,
  signInOptionsSchema,
  signInVerifySchema,
} from "../../api/login/params.ts";
import {
  countCredentials,
  deleteExpiredChallenges,
  insertChallenge,
} from "../../db/tables/passkeys.ts";
import { findUsableInvitation } from "../../db/tables/invitations.ts";
import { findUserByUsername, recordLoginDay } from "../../db/tables/users.ts";
import {
  registerPasskey,
  startAuthenticationChallenge,
  verifyPasskeyLogin,
  type PasskeyLoginError,
  type PasskeyRegistrationError,
} from "../../domain/passkeys.ts";
import { issueAccessToken } from "../../domain/tokens.ts";
import { generateToken } from "../../lib/crypto.ts";
import { assertNever } from "../../lib/errors.ts";
import { MISSKEY_CLIENT_SCOPES } from "../../lib/scopes.ts";
import { createLoginSession } from "../../lib/session.ts";
import {
  createAuthenticationOptions,
  createRegistrationOptions,
  relyingParty,
} from "../../lib/webauthn.ts";
import type { AppEnv } from "../../types.ts";
import {
  renderPasskeyRegistrationPage,
  safeReturnTo,
} from "../../ui/passkey.ts";
import { mePayload } from "../misskey/shared.ts";

/**
 * Browser-facing passkey endpoints.
 *
 * Sign-in serves the OAuth and MiAuth consent screens. Registration is a normal
 * signup: it creates the account and binds the passkey in one flow, then signs
 * the new user in.
 *
 * The account row is written only after the WebAuthn ceremony succeeds, so an
 * abandoned or unverified registration never leaves a claimable username
 * behind.
 *
 * Signup is open or invite-only per instance (`OPEN_REGISTRATIONS`). When it is
 * not "true", registration requires an unused invitation code.
 */

const REGISTRATION_CHALLENGE_TTL_MS = 5 * 60 * 1000;

function loginError(c: Context<AppEnv>, error: PasskeyLoginError): Response {
  switch (error) {
    case "expired_challenge":
      return c.json({ error: "This sign-in attempt has expired." }, 400);
    case "unknown_credential":
    case "verification_failed":
      return c.json({ error: "Sign-in failed." }, 401);
    default:
      return assertNever(error);
  }
}

function registrationError(
  c: Context<AppEnv>,
  error: PasskeyRegistrationError,
): Response {
  switch (error) {
    case "expired_challenge":
      return c.json({ error: "This registration attempt has expired." }, 400);
    case "username_taken":
      return c.json({ error: "username is already taken" }, 409);
    case "user_kek_missing":
      return c.json({ error: "USER_KEK is not configured" }, 503);
    case "invalid_keys":
      return c.json({ error: "Invalid actor keys." }, 400);
    case "invalid_invitation":
      return c.json({ error: "invitation code is invalid or expired" }, 403);
    case "verification_failed":
      return c.json({ error: "Passkey registration failed." }, 400);
    case "duplicate":
      return c.json({ error: "This passkey is already registered." }, 409);
    default:
      return assertNever(error);
  }
}

/**
 * Invite-only instances require a usable invitation code. Open instances skip
 * the check. The verify step re-checks and consumes the code atomically, so
 * this is only the early rejection for `/options`.
 */
async function registrationGate(
  c: Context<AppEnv>,
  invitationCode: string | null,
): Promise<Response | null> {
  if (c.env.OPEN_REGISTRATIONS === "true") return null;
  if (invitationCode == null) {
    return c.json({ error: "invitation code is required" }, 403);
  }
  if ((await findUsableInvitation(c.env.DB, invitationCode)) == null) {
    return c.json({ error: "invitation code is invalid or expired" }, 403);
  }
  return null;
}

export const loginRoutes = new Hono<AppEnv>();

/** Registration page. WebAuthn needs it served from the RP origin. */
loginRoutes.get("/login", (c) => renderPasskeyRegistrationPage(c));

loginRoutes.post(
  "/login/register/options",
  loginJson(passkeyOptionsSchema),
  async (c) => {
    const { username, name, invitationCode } = c.req.valid("json");
    const closed = await registrationGate(c, invitationCode?.trim() ?? null);
    if (closed != null) return closed;

    if ((await findUserByUsername(c.env.DB, username)) != null) {
      return c.json({ error: "username is already taken" }, 409);
    }

    const options = await createRegistrationOptions(
      c.env,
      c.req.raw,
      username,
      username,
    );

    const now = Date.now();
    const id = generateToken();
    await insertChallenge(c.env.DB, {
      id,
      challenge: options.challenge,
      user_id: null,
      username,
      kind: "registration",
      return_to: null,
      expires_at: now + REGISTRATION_CHALLENGE_TTL_MS,
      created_at: new Date(now).toISOString(),
    });
    await deleteExpiredChallenges(c.env.DB, now);

    return c.json({
      id,
      options,
      name: name ?? null,
      // Lets the page explain that passkeys cannot cross origins in browsers
      // without Related Origin Requests.
      instanceOrigin: relyingParty(c.env, c.req.raw).origin,
    });
  },
);

loginRoutes.post(
  "/login/register/verify",
  loginJson(passkeyRegistrationSchema),
  async (c) => {
    const input = c.req.valid("json");
    const invitationCode = input.invitationCode?.trim() ?? null;
    const closed = await registrationGate(c, invitationCode);
    if (closed != null) return closed;

    const result = await registerPasskey(c.env, c.req.raw, {
      challengeId: input.id,
      response: input.response as unknown as RegistrationResponseJSON,
      name: input.name ?? null,
      keys: input.keys,
      invitationCode,
    });
    if (!result.ok) return registrationError(c, result.reason);

    const rp = relyingParty(c.env, c.req.raw);
    await createLoginSession(c, result.user.id, rp.origin);
    await recordLoginDay(
      c.env.DB,
      result.user,
      new Date().toISOString().slice(0, 10),
    );
    // Also mint a Misskey token: the official signup dialog runs this passkey
    // ceremony and then hands the token to `login()`.
    const token = await issueAccessToken(
      c.env.DB,
      result.user.id,
      MISSKEY_CLIENT_SCOPES,
    );
    return c.json({
      ok: true,
      redirect: "/",
      token,
      user: await mePayload(c, result.user),
    });
  },
);

loginRoutes.post(
  "/login/options",
  loginJson(signInOptionsSchema),
  async (c) => {
    const body = c.req.valid("json");

    if ((await countCredentials(c.env.DB)) === 0) {
      return c.json({ error: "No passkey is registered." }, 409);
    }

    const options = await createAuthenticationOptions(c.env, c.req.raw);
    const id = await startAuthenticationChallenge(
      c.env.DB,
      options.challenge,
      safeReturnTo(body.return_to),
    );
    return c.json({
      id,
      options,
      instanceOrigin: relyingParty(c.env, c.req.raw).origin,
    });
  },
);

loginRoutes.post("/login/verify", loginJson(signInVerifySchema), async (c) => {
  const body = c.req.valid("json");
  const result = await verifyPasskeyLogin(c.env, c.req.raw, {
    challengeId: body.id,
    response: body.response as unknown as AuthenticationResponseJSON,
  });
  if (!result.ok) return loginError(c, result.reason);

  const rp = relyingParty(c.env, c.req.raw);
  await createLoginSession(c, result.user.id, rp.origin);
  await recordLoginDay(
    c.env.DB,
    result.user,
    new Date().toISOString().slice(0, 10),
  );
  return c.json({ ok: true, redirect: result.redirect });
});
