import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Hono } from "hono";
import { ulid } from "ulid";
import type { Context } from "hono";

import {
  parsePasskeyOptionsInput,
  parsePasskeyRegistrationInput,
  type PasskeyRegistrationInputError,
} from "../api/login/params.ts";
import { findUserByUsername, insertUserWithKeys } from "../db/index.ts";
import {
  countCredentials,
  deleteExpiredChallenges,
  insertChallenge,
  listCredentials,
} from "../db/passkeys.ts";
import {
  registerPasskey,
  startAuthenticationChallenge,
  verifyPasskeyLogin,
  type PasskeyLoginError,
  type PasskeyRegistrationError,
} from "../domain/passkeys.ts";
import {
  createAuthenticationOptions,
  createLoginSession,
  createRegistrationOptions,
  relyingParty,
} from "../lib/auth.ts";
import { generateToken } from "../lib/crypto.ts";
import { assertNever } from "../lib/errors.ts";
import { isRecord, readJsonObject, stringValue } from "../lib/http.ts";
import type { AppEnv } from "../types.ts";
import { renderPasskeyRegistrationPage, safeReturnTo } from "../ui/passkey.ts";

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

function registrationInputError(
  c: Context<AppEnv>,
  error: PasskeyRegistrationInputError,
): Response {
  switch (error) {
    case "missing_challenge_id":
      return c.json({ error: "missing challenge id" }, 400);
    case "missing_response":
      return c.json({ error: "missing response" }, 400);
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

loginRoutes.post("/login/register/options", async (c) => {
  const closed = registrationClosed(c);
  if (closed != null) return closed;

  const values = await readJsonObject(c);
  if (values == null) return c.json({ error: "invalid JSON body" }, 400);
  const { username, name } = parsePasskeyOptionsInput(values);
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
    if (!c.env.USER_KEK) {
      return c.json({ error: "USER_KEK is not configured" }, 503);
    }
    const now = new Date().toISOString();
    const id = ulid();
    try {
      // Fedify's JWK helpers live in the AP layer. Import them lazily so that
      // loading the route tree does not pull in `@fedify/fedify`.
      const { generateEncryptedActorKeys } = await import("../ap/keys.ts");
      const keys = await generateEncryptedActorKeys(c.env.USER_KEK, now);
      await insertUserWithKeys(
        c.env.DB,
        {
          id,
          username,
          display_name: username,
          bio: "",
          created_at: now,
          updated_at: now,
        },
        keys,
      );
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes("UNIQUE constraint failed")
      ) {
        return c.json({ error: "username is already taken" }, 409);
      }
      throw error;
    }
    user = await findUserByUsername(c.env.DB, username);
    if (user == null) {
      return c.json({ error: "failed to create user" }, 500);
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

  return c.json({ id, options, name });
});

loginRoutes.post("/login/register/verify", async (c) => {
  const closed = registrationClosed(c);
  if (closed != null) return closed;

  const values = await readJsonObject(c);
  if (values == null) return c.json({ error: "invalid JSON body" }, 400);
  const input = parsePasskeyRegistrationInput(values);
  if (!input.ok) return registrationInputError(c, input.reason);

  const result = await registerPasskey(c.env, c.req.raw, {
    challengeId: input.challengeId,
    response: input.response as unknown as RegistrationResponseJSON,
    name: input.name,
  });
  if (!result.ok) return registrationError(c, result.reason);

  const rp = relyingParty(c.env, c.req.raw);
  await createLoginSession(c, result.user.id, rp.origin);
  return c.json({ ok: true, redirect: "/" });
});

loginRoutes.post("/login/options", async (c) => {
  const body = await readJsonObject(c);
  if (body == null) return c.json({ error: "invalid JSON body" }, 400);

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
});

loginRoutes.post("/login/verify", async (c) => {
  const body = await readJsonObject(c);
  if (body == null) return c.json({ error: "invalid JSON body" }, 400);

  const challengeId = stringValue(body, "id");
  if (challengeId == null) {
    return c.json({ error: "missing challenge id" }, 400);
  }

  const response = body.response;
  if (!isRecord(response) || typeof response.id !== "string") {
    return c.json({ error: "missing response" }, 400);
  }

  const result = await verifyPasskeyLogin(c.env, c.req.raw, {
    challengeId,
    response: response as unknown as AuthenticationResponseJSON,
  });
  if (!result.ok) return loginError(c, result.reason);

  const rp = relyingParty(c.env, c.req.raw);
  await createLoginSession(c, result.user.id, rp.origin);
  return c.json({ ok: true, redirect: result.redirect });
});
