import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { ulid } from "ulid";

import {
  consumeChallenge,
  deleteExpiredChallenges,
  findCredentialByCredentialId,
  insertChallenge,
  insertCredential,
  touchCredential,
} from "../db/tables/passkeys.ts";
import {
  consumeInvitation,
  markInvitationUsedBy,
} from "../db/tables/invitations.ts";
import { findUserById, type UserRecord } from "../db/tables/users.ts";
import type { ActorKeyInput } from "../ap/keys.ts";
import type { Env } from "../env.ts";
import {
  joinTransports,
  verifyAuthentication,
  verifyRegistration,
} from "../lib/webauthn.ts";
import { generateToken } from "../lib/crypto.ts";
import { createLocalAccount } from "./registration.ts";

const CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * Passkey sign-in as a domain flow.
 *
 * The browser obtains options, runs the WebAuthn ceremony, and posts the
 * assertion back. This module owns challenge consumption, credential lookup,
 * verification, and the counter update. HTTP mapping stays in the route.
 */

export type PasskeyLoginError =
  | "expired_challenge"
  | "unknown_credential"
  | "verification_failed";

export type PasskeyLoginResult =
  | { ok: true; user: UserRecord; redirect: string }
  | { ok: false; reason: PasskeyLoginError };

/** Issues a single-use authentication challenge and returns its id. */
export async function startAuthenticationChallenge(
  db: D1Database,
  challenge: string,
  returnTo: string,
  now = Date.now(),
): Promise<string> {
  const id = generateToken();
  await insertChallenge(db, {
    id,
    challenge,
    user_id: null,
    username: null,
    kind: "authentication",
    return_to: returnTo,
    expires_at: now + CHALLENGE_TTL_MS,
    created_at: new Date(now).toISOString(),
  });
  // Keep the table small without a cron trigger.
  await deleteExpiredChallenges(db, now);
  return id;
}

export async function verifyPasskeyLogin(
  env: Env,
  request: Request,
  input: { challengeId: string; response: AuthenticationResponseJSON },
): Promise<PasskeyLoginResult> {
  // Single use: the challenge is gone even if verification fails.
  const challenge = await consumeChallenge(env.DB, input.challengeId);
  if (challenge == null || challenge.kind !== "authentication") {
    return { ok: false, reason: "expired_challenge" };
  }

  const credential = await findCredentialByCredentialId(
    env.DB,
    input.response.id,
  );
  if (credential == null) return { ok: false, reason: "unknown_credential" };

  const user = await findUserById(env.DB, credential.user_id);
  if (user == null) return { ok: false, reason: "unknown_credential" };

  let verified;
  try {
    verified = await verifyAuthentication(
      env,
      request,
      input.response,
      challenge.challenge,
      credential,
    );
  } catch {
    return { ok: false, reason: "verification_failed" };
  }
  if (!verified.verified) return { ok: false, reason: "verification_failed" };

  await touchCredential(
    env.DB,
    credential.id,
    verified.authenticationInfo.newCounter,
    new Date().toISOString(),
  );
  return {
    ok: true,
    user,
    redirect: challenge.return_to ?? "/",
  };
}

export type PasskeyRegistrationError =
  | "expired_challenge"
  | "username_taken"
  | "user_kek_missing"
  | "invalid_keys"
  | "invalid_invitation"
  | "verification_failed"
  | "duplicate";

export type PasskeyRegistrationResult =
  | { ok: true; id: string; user: UserRecord }
  | { ok: false; reason: PasskeyRegistrationError };

export async function registerPasskey(
  env: Env,
  request: Request,
  input: {
    challengeId: string;
    response: RegistrationResponseJSON;
    name: string | null;
    keys: ActorKeyInput;
    invitationCode: string | null;
  },
): Promise<PasskeyRegistrationResult> {
  const challenge = await consumeChallenge(env.DB, input.challengeId);
  if (
    challenge == null ||
    challenge.kind !== "registration" ||
    challenge.username == null
  ) {
    return { ok: false, reason: "expired_challenge" };
  }

  let verification;
  try {
    verification = await verifyRegistration(
      env,
      request,
      input.response,
      challenge.challenge,
    );
  } catch {
    return { ok: false, reason: "verification_failed" };
  }
  const info = verification.registrationInfo;
  if (!verification.verified || info == null) {
    return { ok: false, reason: "verification_failed" };
  }

  // Invite-only registration: claim the code only after the WebAuthn ceremony
  // succeeds, so a bad authenticator response cannot burn it. The code is
  // claimed before the account insert; losing it to a rare username race or an
  // invalid actor key is preferable to allowing the same code to be reused.
  if (env.OPEN_REGISTRATIONS !== "true") {
    if (
      input.invitationCode == null ||
      !(await consumeInvitation(env.DB, input.invitationCode))
    ) {
      return { ok: false, reason: "invalid_invitation" };
    }
  }

  // The account is created only after the ceremony succeeds, so an abandoned
  // registration cannot reserve the username.
  const created = await createLocalAccount(
    env.DB,
    env.USER_KEK,
    challenge.username,
    input.keys,
  );
  if (!created.ok) return { ok: false, reason: created.reason };
  const user = created.user;
  if (env.OPEN_REGISTRATIONS !== "true" && input.invitationCode != null) {
    await markInvitationUsedBy(env.DB, input.invitationCode, user.id);
  }

  const id = ulid();
  const stored = await insertCredential(env.DB, {
    id,
    user_id: user.id,
    credential_id: info.credential.id,
    public_key: info.credential.publicKey,
    counter: info.credential.counter,
    transports: joinTransports(info.credential.transports),
    device_type: info.credentialDeviceType,
    backed_up: info.credentialBackedUp,
    name: input.name,
    created_at: new Date().toISOString(),
  });
  if (!stored) return { ok: false, reason: "duplicate" };

  return { ok: true, id, user };
}
