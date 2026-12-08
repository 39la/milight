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

import type { CredentialRecord } from "../db/tables/passkeys.ts";
import type { Env } from "../env.ts";
import { resolveOrigin } from "./origin.ts";

/**
 * WebAuthn configuration and the thin wrapper around
 * `@simplewebauthn/server`.
 *
 * The relying party is derived from the canonical origin, so local development
 * (`http://localhost:8787`) and production use different RP IDs. Passkeys are
 * therefore registered per origin, which is what WebAuthn requires and not an
 * application choice.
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

/**
 * Options for a new account's first passkey.
 *
 * The WebAuthn user handle is generated here and never reused: authentication
 * looks credentials up by credential ID, and the server keeps no user row until
 * the registration is verified.
 */
export async function createRegistrationOptions(
  env: Env,
  request: Request,
  username: string,
  displayName: string,
): Promise<PublicKeyCredentialCreationOptionsJSON> {
  const rp = relyingParty(env, request);
  return await generateRegistrationOptions({
    rpName: rp.rpName,
    rpID: rp.rpId,
    userID: new Uint8Array(new TextEncoder().encode(crypto.randomUUID())),
    userName: username,
    userDisplayName: displayName || username,
    attestationType: "none",
    excludeCredentials: [],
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
