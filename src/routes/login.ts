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
} from "../api/login/params.ts";
import { findUserByUsername } from "../db/tables/users.ts";
import {
  countCredentials,
  deleteExpiredChallenges,
  insertChallenge,
  listCredentials,
} from "../db/tables/passkeys.ts";
import {
  registerPasskey,
  startAuthenticationChallenge,
  verifyPasskeyLogin,
  type PasskeyLoginError,
  type PasskeyRegistrationError,
} from "../domain/passkeys.ts";
import { createLocalAccount } from "../domain/registration.ts";
import { issueAccessToken } from "../domain/tokens.ts";
import {
  createAuthenticationOptions,
  createLoginSession,
  createRegistrationOptions,
  relyingParty,
} from "../lib/auth.ts";
import { generateToken } from "../lib/crypto.ts";
import { assertNever } from "../lib/errors.ts";
import type { AppEnv } from "../types.ts";
import { renderPasskeyRegistrationPage, safeReturnTo } from "../ui/passkey.ts";
import { mePayload } from "./misskey/shared.ts";

/**
 * Browser-facing passkey endpoints.
 *
 * Sign-in serves the OAuth and MiAuth consent screens. Registration is a normal
 * signup: it creates the account and binds the passkey in one flow, then signs
 * the new user in.
 *
 * Signup is either open or closed per instance (`OPEN_REGISTRATIONS`). There is
 * no per-user registration token yet; an operator-issued one-time token can be
 * added later without changing the flow.
 */

const USERNAME_PATTERN = /^[a-z0-9_]{1,30}$/;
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
    case "user_not_found":
      return c.json({ error: "user not found" }, 404);
    case "verification_failed":
      return c.json({ error: "Passkey registration failed." }, 400);
    case "duplicate":
      return c.json({ error: "This passkey is already registered." }, 409);
    default:
      return assertNever(error);
  }
}

function registrationClosed(c: Context<AppEnv>): Response | null {
  if (c.env.OPEN_REGISTRATIONS === "true") return null;
  return c.json({ error: "registration is closed" }, 403);
}

export const loginRoutes = new Hono<AppEnv>();

/** Registration page. WebAuthn needs it served from the RP origin. */
loginRoutes.get("/login", (c) => renderPasskeyRegistrationPage(c));

loginRoutes.post(
  "/login/register/options",
  loginJson(passkeyOptionsSchema),
  async (c) => {
    const closed = registrationClosed(c);
    if (closed != null) return closed;

    const { username, name } = c.req.valid("json");
    if (!USERNAME_PATTERN.test(username)) {
      return c.json(
        {
          error:
            "username must be 1-30 characters of lowercase letters, digits, or underscores",
        },
        400,
      );
    }

    let user = await findUserByUsername(c.env.DB, username);
    if (user == null) {
      const created = await createLocalAccount(
        c.env.DB,
        c.env.USER_KEK,
        username,
      );
      if (!created.ok) {
        if (created.reason === "user_kek_missing") {
          return c.json({ error: "USER_KEK is not configured" }, 503);
        }
        user = await findUserByUsername(c.env.DB, username);
        if (user == null) {
          return c.json({ error: "username is already taken" }, 409);
        }
      } else {
        user = created.user;
      }
    }

    const existing = await listCredentials(c.env.DB, user.id);
    if (existing.length > 0) {
      // The account is already usable. Adding another passkey is an authenticated
      // action, not part of signup.
      return c.json({ error: "username is already taken" }, 409);
    }

    const options = await createRegistrationOptions(
      c.env,
      c.req.raw,
      user,
      existing,
    );

    const now = Date.now();
    const id = generateToken();
    await insertChallenge(c.env.DB, {
      id,
      challenge: options.challenge,
      user_id: user.id,
      kind: "registration",
      return_to: null,
      expires_at: now + REGISTRATION_CHALLENGE_TTL_MS,
      created_at: new Date(now).toISOString(),
    });
    await deleteExpiredChallenges(c.env.DB, now);

    return c.json({ id, options, name: name ?? null });
  },
);

loginRoutes.post(
  "/login/register/verify",
  loginJson(passkeyRegistrationSchema),
  async (c) => {
    const closed = registrationClosed(c);
    if (closed != null) return closed;

    const input = c.req.valid("json");
    const result = await registerPasskey(c.env, c.req.raw, {
      challengeId: input.id,
      response: input.response as unknown as RegistrationResponseJSON,
      name: input.name ?? null,
    });
    if (!result.ok) return registrationError(c, result.reason);

    const rp = relyingParty(c.env, c.req.raw);
    await createLoginSession(c, result.user.id, rp.origin);
    // Also mint a Misskey token: the official signup dialog runs this passkey
    // ceremony and then hands the token to `login()`.
    const token = await issueAccessToken(c.env.DB, result.user.id, [
      "read",
      "write",
      "follow",
      "push",
    ]);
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
    return c.json({ id, options });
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
  return c.json({ ok: true, redirect: result.redirect });
});
