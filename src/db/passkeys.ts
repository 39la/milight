import type { CredentialDeviceType } from "@simplewebauthn/server";
import { and, asc, count, eq, gt, lte } from "drizzle-orm";

import { orm } from "./client.ts";
import { webauthn_challenges, webauthn_credentials } from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

/**
 * Passkey credentials and the short-lived challenges used to register or
 * authenticate them.
 *
 * Challenges are single-use. They are consumed with a `SELECT` followed by a
 * conditional `DELETE`, so two concurrent requests can never both pass.
 */

export type CredentialRecord = typeof webauthn_credentials.$inferSelect;

export interface NewCredential {
  id: string;
  user_id: string;
  credential_id: string;
  public_key: Uint8Array;
  counter: number;
  transports: string | null;
  device_type: CredentialDeviceType;
  backed_up: boolean;
  name: string | null;
  created_at: string;
}

export type ChallengeKind = "registration" | "authentication";

export type ChallengeRecord = typeof webauthn_challenges.$inferSelect;

export interface NewChallenge {
  id: string;
  challenge: string;
  user_id: string | null;
  kind: ChallengeKind;
  return_to: string | null;
  expires_at: number;
  created_at: string;
}

export async function insertCredential(
  db: D1Database,
  credential: NewCredential,
): Promise<boolean> {
  const inserted = await orm(db)
    .insert(webauthn_credentials)
    .values(
      parseRow(insertSchemas.credential, {
        id: credential.id,
        user_id: credential.user_id,
        credential_id: credential.credential_id,
        public_key: credential.public_key,
        counter: credential.counter,
        transports: credential.transports,
        device_type: credential.device_type,
        backed_up: credential.backed_up ? 1 : 0,
        name: credential.name,
        created_at: credential.created_at,
      }),
    )
    .onConflictDoNothing({ target: webauthn_credentials.credential_id })
    .returning({ id: webauthn_credentials.id });
  return inserted.length === 1;
}

export async function findCredentialByCredentialId(
  db: D1Database,
  credentialId: string,
): Promise<CredentialRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(webauthn_credentials)
      .where(eq(webauthn_credentials.credential_id, credentialId))
      .get()) ?? null
  );
}

export async function listCredentials(
  db: D1Database,
  userId: string,
): Promise<CredentialRecord[]> {
  return await orm(db)
    .select()
    .from(webauthn_credentials)
    .where(eq(webauthn_credentials.user_id, userId))
    .orderBy(asc(webauthn_credentials.created_at));
}

export async function countCredentials(db: D1Database): Promise<number> {
  const row = await orm(db)
    .select({ count: count() })
    .from(webauthn_credentials)
    .get();
  return row?.count ?? 0;
}

export async function touchCredential(
  db: D1Database,
  id: string,
  counter: number,
  lastUsedAt: string,
): Promise<void> {
  await orm(db)
    .update(webauthn_credentials)
    .set({ counter, last_used_at: lastUsedAt })
    .where(eq(webauthn_credentials.id, id));
}

export async function deleteCredential(
  db: D1Database,
  id: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(webauthn_credentials)
    .where(eq(webauthn_credentials.id, id))
    .returning({ id: webauthn_credentials.id });
  return deleted.length > 0;
}

export async function insertChallenge(
  db: D1Database,
  challenge: NewChallenge,
): Promise<void> {
  await orm(db)
    .insert(webauthn_challenges)
    .values(parseRow(insertSchemas.challenge, challenge));
}

/**
 * Returns the challenge and deletes it in the same call. `null` means the ID is
 * unknown, already used, or expired.
 */
export async function consumeChallenge(
  db: D1Database,
  id: string,
  now = Date.now(),
): Promise<ChallengeRecord | null> {
  const client = orm(db);
  const row = await client
    .select()
    .from(webauthn_challenges)
    .where(eq(webauthn_challenges.id, id))
    .get();
  if (row == null) return null;
  if (row.expires_at <= now) {
    await client
      .delete(webauthn_challenges)
      .where(eq(webauthn_challenges.id, id));
    return null;
  }

  const deleted = await client
    .delete(webauthn_challenges)
    .where(
      and(
        eq(webauthn_challenges.id, id),
        gt(webauthn_challenges.expires_at, now),
      ),
    )
    .returning({ id: webauthn_challenges.id });
  if (deleted.length !== 1) return null;
  return row;
}

export async function deleteExpiredChallenges(
  db: D1Database,
  now = Date.now(),
): Promise<void> {
  await orm(db)
    .delete(webauthn_challenges)
    .where(lte(webauthn_challenges.expires_at, now));
}
