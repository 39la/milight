import { ulid } from "ulid";

import type { NewActorKey } from "../db/keys.ts";
import { claimActorKeyPair, releaseActorKeyPair } from "../db/key-pool.ts";
import {
  findUserByUsername,
  insertUserWithKeys,
  type UserRecord,
} from "../db/users.ts";

export type CreateLocalAccountResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: "username_taken" | "user_kek_missing" };

/**
 * Creates a local account with actor keys.
 *
 * Keys come from the pre-generated pool when available, so registration does
 * not pay for RSA generation in the request. Shared by the passkey signup page
 * and the Misskey `/api/signup` endpoint.
 */
export async function createLocalAccount(
  db: D1Database,
  userKek: string | undefined,
  username: string,
  now = new Date().toISOString(),
): Promise<CreateLocalAccountResult> {
  if (userKek == null) return { ok: false, reason: "user_kek_missing" };

  const existing = await findUserByUsername(db, username);
  if (existing != null) return { ok: false, reason: "username_taken" };

  const id = ulid();
  const pooled = await claimActorKeyPair(db, id, now);
  let keys: NewActorKey[];
  if (pooled != null) {
    keys = [
      {
        key_type: "rsa",
        public_jwk: pooled.rsa_public_jwk,
        private_jwk: pooled.rsa_private_jwk,
        created_at: now,
      },
      {
        key_type: "ed25519",
        public_jwk: pooled.ed25519_public_jwk,
        private_jwk: pooled.ed25519_private_jwk,
        created_at: now,
      },
    ];
  } else {
    console.warn(
      "actor key pool is empty; generating actor keys in the request",
    );
    // Fedify's JWK helpers live in the AP layer. Import lazily so the route tree
    // does not pull in `@fedify/fedify` during normal registration.
    const { generateEncryptedActorKeys } = await import("../ap/keys.ts");
    keys = await generateEncryptedActorKeys(userKek, now);
  }

  try {
    await insertUserWithKeys(
      db,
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
    if (pooled != null) await releaseActorKeyPair(db, pooled.id);
    if (
      error instanceof Error &&
      error.message.includes("UNIQUE constraint failed")
    ) {
      return { ok: false, reason: "username_taken" };
    }
    throw error;
  }

  const user = await findUserByUsername(db, username);
  if (user == null) {
    throw new Error("failed to load the account after creating it");
  }
  return { ok: true, user };
}
