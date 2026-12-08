import { ulid } from "ulid";

import {
  encryptActorKeys,
  InvalidActorKeyError,
  type ActorKeyInput,
} from "../ap/keys.ts";
import type { NewActorKey } from "../db/tables/keys.ts";
import type { UserRecord } from "../db/tables/users.ts";
import { insertUserWithKeys } from "../db/writes/registration.ts";

export type CreateLocalAccountResult =
  | { ok: true; user: UserRecord }
  | {
      ok: false;
      reason: "username_taken" | "user_kek_missing" | "invalid_keys";
    };

/**
 * Creates a local account with client-generated actor keys.
 *
 * The browser generates RSA and Ed25519 key pairs during signup, so
 * registration never pays for key generation in the Worker. Keys are validated
 * and encrypted with `USER_KEK` before the user row is written.
 */
export async function createLocalAccount(
  db: D1Database,
  userKek: string | undefined,
  username: string,
  keys: ActorKeyInput,
  now = new Date().toISOString(),
): Promise<CreateLocalAccountResult> {
  if (userKek == null) return { ok: false, reason: "user_kek_missing" };

  let actorKeys: NewActorKey[];
  try {
    actorKeys = await encryptActorKeys(userKek, keys, now);
  } catch (error) {
    if (error instanceof InvalidActorKeyError) {
      return { ok: false, reason: "invalid_keys" };
    }
    throw error;
  }

  const user = await insertUserWithKeys(
    db,
    {
      id: ulid(),
      username,
      display_name: username,
      bio: "",
      created_at: now,
      updated_at: now,
    },
    actorKeys,
  ).catch((error: unknown) => {
    if (
      error instanceof Error &&
      error.message.includes("UNIQUE constraint failed")
    ) {
      return null;
    }
    throw error;
  });

  if (user == null) return { ok: false, reason: "username_taken" };
  return { ok: true, user };
}
