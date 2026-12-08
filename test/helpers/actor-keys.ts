/**
 * Client-side actor keys for tests and the local scenario script.
 *
 * Registration expects the client to generate both key pairs with Web Crypto
 * and send the private JWKs. Keeping the helper identical to the browser code
 * means tests exercise the real validation and encryption path.
 */

export interface ActorKeyJwks {
  rsa: JsonWebKey;
  ed25519: JsonWebKey;
}

export async function createActorKeyJwks(): Promise<ActorKeyJwks> {
  const rsa = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;

  const ed25519 = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;

  return {
    rsa: (await crypto.subtle.exportKey("jwk", rsa.privateKey)) as JsonWebKey,
    ed25519: (await crypto.subtle.exportKey(
      "jwk",
      ed25519.privateKey,
    )) as JsonWebKey,
  };
}
