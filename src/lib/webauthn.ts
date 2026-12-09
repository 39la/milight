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
import * as v from "valibot";

import type { CredentialRecord } from "../db/tables/passkeys.ts";
import type { Env } from "../env.ts";
import { resolveOrigin } from "./origin.ts";

/**
 * WebAuthn configuration and the thin wrapper around
 * `@simplewebauthn/server`.
 *
 * WebAuthn scopes passkeys to an RP ID. The RP ID defaults to the canonical
 * origin's hostname and can be pinned in `config.ts`; changing it invalidates
 * every passkey registered under the previous value.
 *
 * The instance may be served from more than one origin (a custom domain plus
 * the workers.dev URL). WebAuthn only accepts those origins when they are
 * either covered by the RP ID or published as *related origins* at
 * `https://<RP ID>/.well-known/webauthn` (Related Origin Requests). The
 * browser-side flow is implemented in `src/ui/passkey.ts`; the document is
 * served from `src/routes/well-known.ts`.
 */

export interface RelyingParty {
  /** Canonical origin from `INSTANCE_ORIGIN`. */
  origin: string;
  /** RP ID that scopes every credential. */
  rpId: string;
  /** Name shown by authenticators. */
  rpName: string;
  /** Origins accepted in `clientDataJSON.origin`, canonical origin first. */
  origins: string[];
  /** Allowed origins the RP ID does not cover, in the same order. */
  relatedOrigins: string[];
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Hostname syntax from RFC 1123. An RP ID is a hostname, never a URL, port, or
// path; `localhost` is valid for local development.
const HOSTNAME =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?))*$/i;

const allowedOriginsSchema = v.pipe(
  v.string(),
  v.parseJson(),
  v.array(v.string()),
);

/** True when `hostname` is the RP ID or one of its subdomains. */
export function hostMatchesRpId(rpId: string, hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === rpId || host.endsWith(`.${rpId}`);
}

/** Allowed origins that need to be published as related origins. */
export function relatedOriginsFor(rpId: string, origins: string[]): string[] {
  return origins.filter(
    (origin) => !hostMatchesRpId(rpId, new URL(origin).hostname),
  );
}

/**
 * Normalizes a configured origin. Production is HTTPS-only; local development
 * is the one place where `http://localhost` is allowed.
 */
function normalizeOrigin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`expected an absolute origin, got "${value}"`);
  }
  if (
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new Error(`expected an origin without a path, got "${value}"`);
  }
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))
  ) {
    throw new Error(`expected an https origin, got "${value}"`);
  }
  return url.origin;
}

function parseAllowedOrigins(env: Env, canonical: string): string[] {
  const raw = env.PASSKEY_ALLOWED_ORIGINS?.trim();
  if (raw == null || raw === "") return [canonical];
  const parsed = v.safeParse(allowedOriginsSchema, raw);
  if (!parsed.success) {
    throw new Error("PASSKEY_ALLOWED_ORIGINS must be a JSON array of origins");
  }
  const origins = parsed.output.map((value) => normalizeOrigin(value));
  // The canonical origin is always accepted, even if the binding omits it.
  return [...new Set([canonical, ...origins])];
}

export function relyingParty(env: Env, request: Request): RelyingParty {
  const origin = normalizeOrigin(resolveOrigin(env, request));
  const rpId = (
    env.PASSKEY_RP_ID?.trim() || new URL(origin).hostname
  ).toLowerCase();
  if (!HOSTNAME.test(rpId)) {
    throw new Error(`PASSKEY_RP_ID is not a valid hostname: ${rpId}`);
  }
  const origins = parseAllowedOrigins(env, origin);
  return {
    origin,
    rpId,
    rpName:
      env.PASSKEY_RP_NAME?.trim() || env.INSTANCE_NAME?.trim() || "milight",
    origins,
    relatedOrigins: relatedOriginsFor(rpId, origins),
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
    // Every allowed origin is valid here: a ceremony started from the
    // workers.dev URL reports that origin even though the credential is scoped
    // to the custom domain's RP ID.
    expectedOrigin: rp.origins,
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
    expectedOrigin: rp.origins,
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
