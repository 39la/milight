import { base64UrlDecode } from "../lib/crypto.ts";
import {
  findActorKeys,
  type ActorKeyRecord,
  type NewActorKey,
} from "../db/tables/keys.ts";

/**
 * Imports a JWK without pulling Fedify's JSON-LD/RDF bundle into startup.
 *
 * This mirrors Fedify's `importJwk` for the two key types the actor uses.
 * `ap/keys.ts` is on the signup path, so a static Fedify import would make
 * every cold start initialize the federation bundle.
 */
async function importJwk(
  jwk: JsonWebKey,
  type: "private" | "public",
): Promise<CryptoKey> {
  if (jwk.kty === "RSA" && jwk.alg === "RS256") {
    return await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      true,
      type === "public" ? ["verify"] : ["sign"],
    );
  }
  if (jwk.kty === "OKP" && jwk.crv === "Ed25519") {
    const clean = { ...jwk };
    // Fedify strips `alg` for Ed25519 on Workers; Web Crypto rejects it there.
    if (navigator?.userAgent === "Cloudflare-Workers") delete clean.alg;
    return await crypto.subtle.importKey(
      "jwk",
      clean,
      "Ed25519",
      true,
      type === "public" ? ["verify"] : ["sign"],
    );
  }
  throw new TypeError("Unsupported JWK format.");
}

/**
 * Actor signing keys.
 *
 * The browser generates the RSA and Ed25519 key pairs as part of signup and
 * posts the private JWKs once. The server validates them, derives the public
 * JWKs, and encrypts the private material with `USER_KEK` before it reaches D1.
 * Generating keys on the client keeps RSA generation out of the Worker's CPU
 * budget.
 */

export interface ActorKeyInput {
  rsa: JsonWebKey;
  ed25519: JsonWebKey;
}

export class InvalidActorKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidActorKeyError";
  }
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function importKek(kekBase64: string): Promise<CryptoKey> {
  const raw = decodeBase64(kekBase64);
  if (raw.byteLength !== 32) {
    throw new Error("USER_KEK must be a base64-encoded 32-byte AES-GCM key");
  }
  return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

async function encryptJwk(jwk: JsonWebKey, kek: CryptoKey): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = new TextEncoder().encode(JSON.stringify(jwk));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, kek, plaintext),
  );
  return `v1.${encodeBase64(iv)}.${encodeBase64(ciphertext)}`;
}

async function decryptJwk(
  payload: string,
  kek: CryptoKey,
): Promise<JsonWebKey> {
  const parts = payload.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted key format");
  }
  const iv = decodeBase64(parts[1]!);
  const ciphertext = decodeBase64(parts[2]!);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    kek,
    ciphertext,
  );
  return JSON.parse(new TextDecoder().decode(plaintext)) as JsonWebKey;
}

/**
 * Normalizes a client-supplied private JWK and rejects keys Fedify cannot use.
 *
 * RSA is pinned to RS256 and at least 2048 bits; Ed25519 must be a raw OKP
 * key. The public half is derived here instead of being trusted from the
 * request, so the stored pair is always consistent.
 */
async function normalizePrivateJwk(
  keyType: "rsa" | "ed25519",
  jwk: JsonWebKey,
): Promise<JsonWebKey> {
  if (jwk == null || typeof jwk !== "object") {
    throw new InvalidActorKeyError(`missing ${keyType} key`);
  }

  if (keyType === "rsa") {
    if (
      jwk.kty !== "RSA" ||
      typeof jwk.n !== "string" ||
      typeof jwk.e !== "string" ||
      typeof jwk.d !== "string" ||
      jwk.e !== "AQAB"
    ) {
      throw new InvalidActorKeyError("invalid RSA key");
    }
    let modulusBytes: number;
    try {
      modulusBytes = base64UrlDecode(jwk.n).byteLength;
    } catch {
      throw new InvalidActorKeyError("invalid RSA modulus");
    }
    if (modulusBytes < 256) {
      throw new InvalidActorKeyError("RSA key must be at least 2048 bits");
    }
    return { ...jwk, alg: "RS256", key_ops: ["sign"], ext: true };
  }

  if (
    jwk.kty !== "OKP" ||
    jwk.crv !== "Ed25519" ||
    typeof jwk.x !== "string" ||
    typeof jwk.d !== "string"
  ) {
    throw new InvalidActorKeyError("invalid Ed25519 key");
  }
  return { ...jwk, alg: "Ed25519", key_ops: ["sign"], ext: true };
}

function publicJwk(
  keyType: "rsa" | "ed25519",
  privateJwk: JsonWebKey,
): JsonWebKey {
  if (keyType === "rsa") {
    return {
      kty: "RSA",
      n: privateJwk.n,
      e: privateJwk.e,
      alg: "RS256",
      key_ops: ["verify"],
      ext: true,
    };
  }
  return {
    kty: "OKP",
    crv: "Ed25519",
    x: privateJwk.x,
    alg: "Ed25519",
    key_ops: ["verify"],
    ext: true,
  };
}

/**
 * Validates client-generated key pairs and encrypts the private halves for
 * storage in `actor_keys`.
 */
export async function encryptActorKeys(
  kekBase64: string,
  input: ActorKeyInput,
  createdAt: string,
): Promise<NewActorKey[]> {
  const kek = await importKek(kekBase64);
  const keys: NewActorKey[] = [];

  for (const keyType of ["rsa", "ed25519"] as const) {
    const privateJwk = await normalizePrivateJwk(keyType, input[keyType]);
    try {
      await importJwk(privateJwk, "private");
    } catch {
      throw new InvalidActorKeyError(`invalid ${keyType} key`);
    }
    keys.push({
      key_type: keyType,
      public_jwk: JSON.stringify(publicJwk(keyType, privateJwk)),
      private_jwk: await encryptJwk(privateJwk, kek),
      created_at: createdAt,
    });
  }

  return keys;
}

/** Decrypts stored private JWKs and imports usable Web Crypto key pairs. */
export async function loadActorKeyPairs(
  rows: ActorKeyRecord[],
  kekBase64: string,
): Promise<CryptoKeyPair[]> {
  const kek = await importKek(kekBase64);
  const pairs: CryptoKeyPair[] = [];
  for (const row of rows) {
    const privateJwk = await decryptJwk(row.private_jwk, kek);
    const publicJwk = JSON.parse(row.public_jwk) as JsonWebKey;
    pairs.push({
      privateKey: await importJwk(privateJwk, "private"),
      publicKey: await importJwk(publicJwk, "public"),
    });
  }
  return pairs;
}

const ACTOR_KEY_PAIRS_TTL_MS = 5 * 60 * 1000;

interface CachedActorKeyPairs {
  expiresAt: number;
  pairs: Promise<CryptoKeyPair[]>;
}

let actorKeyPairsCache = new WeakMap<
  D1Database,
  Map<string, CachedActorKeyPairs>
>();

/** Drops cached actor key pairs (tests reset the database between cases). */
export function clearActorKeyPairsCache(): void {
  actorKeyPairsCache = new WeakMap();
}

/**
 * Per-isolate cache for decrypted actor key pairs.
 *
 * Actor keys are written once at registration and never rotated in place, so
 * repeated key dispatcher calls (inbox verification, outbound signing, and
 * queue delivery) can reuse the parsed Web Crypto keys instead of re-reading
 * D1 and re-running AES-GCM decryption + JWK import on every request. The TTL
 * bounds staleness if key storage ever changes outside this process.
 */
export async function loadActorKeyPairsCached(
  db: D1Database,
  userId: string,
  kekBase64: string,
): Promise<CryptoKeyPair[]> {
  const now = Date.now();
  let byUser = actorKeyPairsCache.get(db);
  if (byUser == null) {
    byUser = new Map();
    actorKeyPairsCache.set(db, byUser);
  }
  const cached = byUser.get(userId);
  if (cached != null && cached.expiresAt > now) return await cached.pairs;

  const pairs = (async () => {
    const rows = await findActorKeys(db, userId);
    return await loadActorKeyPairs(rows, kekBase64);
  })();
  byUser.set(userId, { expiresAt: now + ACTOR_KEY_PAIRS_TTL_MS, pairs });
  try {
    return await pairs;
  } catch (error) {
    byUser.delete(userId);
    throw error;
  }
}
