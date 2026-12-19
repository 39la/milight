// SPDX-License-Identifier: AGPL-3.0-or-later

import { base64UrlDecode, base64UrlEncode, randomBytes } from "./crypto.ts";

/**
 * Short-lived, kind-bound credentials for the streaming Durable Object.
 *
 * The Worker authenticates bearer tokens and mints one of these tickets for
 * the DO. The DO derives the actor from the verified ticket instead of
 * trusting client-controlled headers. Tickets are never sent to the client.
 */

export const STREAMING_KINDS = [
  "mastodon-user",
  "mastodon-public",
  "mastodon-local",
  "misskey",
] as const;

export type StreamingKind = (typeof STREAMING_KINDS)[number];

export function isStreamingKind(value: string | null): value is StreamingKind {
  return (
    value != null && (STREAMING_KINDS as readonly string[]).includes(value)
  );
}

const TICKET_TTL_MS = 30_000;
const KEY_INFO = new TextEncoder().encode("milight-streaming-ticket-v1");

function decodeKek(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.byteLength !== 32) {
    throw new Error("USER_KEK must be a base64-encoded 32-byte key");
  }
  return bytes;
}

async function ticketKey(userKek: string): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    "raw",
    decodeKek(userKek),
    "HKDF",
    false,
    ["deriveKey"],
  );
  return await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: KEY_INFO,
    },
    material,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function encodePayload(fields: readonly string[]): string {
  return base64UrlEncode(new TextEncoder().encode(fields.join("\n")));
}

export async function createStreamingTicket(
  userKek: string,
  actorId: string,
  kind: StreamingKind,
  now = Date.now(),
): Promise<string> {
  const key = await ticketKey(userKek);
  const payload = encodePayload([
    kind,
    actorId,
    String(now + TICKET_TTL_MS),
    base64UrlEncode(randomBytes(8)),
  ]);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(payload),
  );
  return `${payload}.${base64UrlEncode(new Uint8Array(signature))}`;
}

/** Returns the actor bound to a valid, unexpired ticket, or null. */
export async function verifyStreamingTicket(
  userKek: string,
  ticket: string,
  expectedKind: StreamingKind,
  now = Date.now(),
): Promise<{ actorId: string } | null> {
  try {
    const parts = ticket.split(".");
    if (parts.length !== 2) return null;
    const [payload, signature] = parts;
    if (
      payload == null ||
      payload === "" ||
      signature == null ||
      signature === ""
    ) {
      return null;
    }

    const key = await ticketKey(userKek);
    const valid = await crypto.subtle.verify(
      "HMAC",
      key,
      base64UrlDecode(signature),
      new TextEncoder().encode(payload),
    );
    if (!valid) return null;

    const fields = new TextDecoder()
      .decode(base64UrlDecode(payload))
      .split("\n");
    if (fields.length !== 4) return null;
    const [kind, actorId, expiresRaw, nonce] = fields;
    if (kind !== expectedKind || actorId == null || actorId === "") return null;
    if (nonce == null || nonce === "") return null;
    const expiresAt = Number(expiresRaw);
    if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
    return { actorId };
  } catch {
    return null;
  }
}
