/**
 * A software authenticator for tests.
 *
 * WebAuthn cannot run inside `app.request()`, so tests generate real P-256
 * keys and construct the attestation / assertion structures the server
 * verifies. This keeps the verification path (CBOR, COSE, DER signatures)
 * on the real code path instead of stubbing it.
 */

const encoder = new TextEncoder();

export interface TestPasskey {
  credentialId: Uint8Array;
  privateKey: CryptoKey;
  /** Base64url JWK coordinates of the public key. */
  x: string;
  y: string;
  rpId: string;
  counter: number;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function uint16(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value);
  return out;
}

function uint32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
}

function cborHeader(major: number, length: number): Uint8Array {
  if (length < 24) return Uint8Array.of((major << 5) | length);
  if (length < 0x100) return Uint8Array.of((major << 5) | 24, length);
  if (length < 0x10000) {
    const out = new Uint8Array(3);
    out[0] = (major << 5) | 25;
    new DataView(out.buffer).setUint16(1, length);
    return out;
  }
  const out = new Uint8Array(5);
  out[0] = (major << 5) | 26;
  new DataView(out.buffer).setUint32(1, length);
  return out;
}

/** CBOR unsigned integer. */
function cborUint(value: number): Uint8Array {
  return concat(cborHeader(0, value), new Uint8Array(0));
}

/** CBOR negative integer, e.g. `cborNint(-7)` encodes -7. */
function cborNint(value: number): Uint8Array {
  return concat(cborHeader(1, -1 - value), new Uint8Array(0));
}

function cborBytes(value: Uint8Array): Uint8Array {
  return concat(cborHeader(2, value.length), value);
}

function cborText(value: string): Uint8Array {
  const bytes = encoder.encode(value);
  return concat(cborHeader(3, bytes.length), bytes);
}

function cborMap(entries: Array<[Uint8Array, Uint8Array]>): Uint8Array {
  return concat(cborHeader(5, entries.length), ...entries.flat());
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "="));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Wraps a raw signature component as a DER INTEGER. */
function derInteger(raw: Uint8Array): Uint8Array {
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0) start += 1;
  const value = raw.slice(start);
  const prefix = (value[0]! & 0x80) === 0 ? [] : [0];
  return concat(
    Uint8Array.of(0x02, value.length + prefix.length),
    Uint8Array.from(prefix),
    value,
  );
}

/** Converts a raw r||s ECDSA signature to the DER form WebAuthn uses. */
function rawToDer(raw: Uint8Array): Uint8Array {
  const half = raw.length / 2;
  const r = derInteger(raw.slice(0, half));
  const s = derInteger(raw.slice(half));
  return concat(Uint8Array.of(0x30, r.length + s.length), r, s);
}

export async function createTestPasskey(rpId: string): Promise<TestPasskey> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey(
    "jwk",
    pair.publicKey,
  )) as JsonWebKey;
  if (jwk.x == null || jwk.y == null) throw new Error("missing EC coordinates");
  return {
    credentialId: crypto.getRandomValues(new Uint8Array(16)),
    privateKey: pair.privateKey,
    x: jwk.x,
    y: jwk.y,
    rpId,
    counter: 0,
  };
}

interface ClientDataOptions {
  type: "webauthn.create" | "webauthn.get";
  challenge: string;
  origin: string;
}

function clientDataJson(options: ClientDataOptions): Uint8Array {
  return encoder.encode(
    JSON.stringify({
      type: options.type,
      challenge: options.challenge,
      origin: options.origin,
      crossOrigin: false,
    }),
  );
}

export interface RegistrationResponseLike {
  id: string;
  rawId: string;
  type: "public-key";
  clientExtensionResults: Record<string, never>;
  response: {
    clientDataJSON: string;
    attestationObject: string;
    transports: string[];
  };
}

export async function registrationResponse(
  passkey: TestPasskey,
  options: { challenge: string; origin: string },
): Promise<RegistrationResponseLike> {
  const { x, y } = passkey;
  const clientDataJSON = clientDataJson({
    type: "webauthn.create",
    challenge: options.challenge,
    origin: options.origin,
  });
  const coseKey = cborMap([
    [cborUint(1), cborUint(2)], // kty: EC2
    [cborUint(3), cborNint(-7)], // alg: ES256
    [cborNint(-1), cborUint(1)], // crv: P-256
    [cborNint(-2), cborBytes(fromBase64Url(x))],
    [cborNint(-3), cborBytes(fromBase64Url(y))],
  ]);
  const authData = concat(
    await sha256(encoder.encode(passkey.rpId)),
    Uint8Array.of(0x5d), // UP | UV | AT | BE | BS
    uint32(passkey.counter),
    new Uint8Array(16), // AAGUID
    uint16(passkey.credentialId.length),
    passkey.credentialId,
    coseKey,
  );
  const attestationObject = cborMap([
    [cborText("fmt"), cborText("none")],
    [cborText("attStmt"), cborMap([])],
    [cborText("authData"), cborBytes(authData)],
  ]);
  const id = toBase64Url(passkey.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64Url(clientDataJSON),
      attestationObject: toBase64Url(attestationObject),
      transports: ["internal"],
    },
  };
}

export interface AuthenticationResponseLike {
  id: string;
  rawId: string;
  type: "public-key";
  clientExtensionResults: Record<string, never>;
  response: {
    clientDataJSON: string;
    authenticatorData: string;
    signature: string;
    userHandle?: string;
  };
}

export async function assertionResponse(
  passkey: TestPasskey,
  options: { challenge: string; origin: string; userHandle?: string },
): Promise<AuthenticationResponseLike> {
  passkey.counter += 1;
  const authData = concat(
    await sha256(encoder.encode(passkey.rpId)),
    Uint8Array.of(0x1d), // UP | UV | BE | BS
    uint32(passkey.counter),
  );
  const clientDataJSON = clientDataJson({
    type: "webauthn.get",
    challenge: options.challenge,
    origin: options.origin,
  });
  const signed = concat(authData, await sha256(clientDataJSON));
  const raw = new Uint8Array(
    await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" },
      passkey.privateKey,
      signed,
    ),
  );
  const id = toBase64Url(passkey.credentialId);
  return {
    id,
    rawId: id,
    type: "public-key",
    clientExtensionResults: {},
    response: {
      clientDataJSON: toBase64Url(clientDataJSON),
      authenticatorData: toBase64Url(authData),
      signature: toBase64Url(rawToDer(raw)),
      ...(options.userHandle == null ? {} : { userHandle: options.userHandle }),
    },
  };
}
