import { exportJwk, generateCryptoKeyPair, importJwk } from "@fedify/fedify";

import type { ActorKeyRecord, NewActorKey } from "../db/tables/keys.ts";

const KEY_SPECS = [
  { keyType: "rsa", algorithm: "RSASSA-PKCS1-v1_5" },
  { keyType: "ed25519", algorithm: "Ed25519" },
] as const;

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
 * Generates the RSA and Ed25519 key pairs Fedify expects, with private keys
 * encrypted by {@link USER_KEK} before they reach D1.
 */
export async function generateEncryptedActorKeys(
  kekBase64: string,
  createdAt: string,
): Promise<NewActorKey[]> {
  const kek = await importKek(kekBase64);
  const keys: NewActorKey[] = [];
  for (const spec of KEY_SPECS) {
    const pair = await generateCryptoKeyPair(spec.algorithm);
    const publicJwk = await exportJwk(pair.publicKey);
    const privateJwk = await exportJwk(pair.privateKey);
    keys.push({
      key_type: spec.keyType,
      public_jwk: JSON.stringify(publicJwk),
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
