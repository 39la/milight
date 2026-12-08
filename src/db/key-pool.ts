/**
 * Pre-generated actor key pairs.
 *
 * RSA key generation does not fit the Workers Free CPU budget, so the operator
 * fills this pool ahead of time (see `scripts/fill-key-pool.ts`).
 *
 * `UPDATE ... RETURNING` claims exactly one unclaimed row with a single
 * statement, so two concurrent registrations cannot receive the same pair.
 * The pool is optional: a missing row signals the caller to fall back to
 * generating keys in the request (which needs a plan with enough CPU).
 */
export interface PooledActorKeyPair {
  id: string;
  rsa_public_jwk: string;
  rsa_private_jwk: string;
  ed25519_public_jwk: string;
  ed25519_private_jwk: string;
}

export async function claimActorKeyPair(
  db: D1Database,
  userId: string,
  now: string,
): Promise<PooledActorKeyPair | null> {
  return await db
    .prepare(
      `UPDATE actor_key_pool
          SET claimed_at = ?, claimed_user_id = ?
        WHERE id = (
          SELECT id FROM actor_key_pool
           WHERE claimed_at IS NULL
           ORDER BY created_at, id
           LIMIT 1
        )
        RETURNING id, rsa_public_jwk, rsa_private_jwk,
                  ed25519_public_jwk, ed25519_private_jwk`,
    )
    .bind(now, userId)
    .first<PooledActorKeyPair>();
}

/** Returns a claimed pair after a failed user insert so it can be reused. */
export async function releaseActorKeyPair(
  db: D1Database,
  id: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE actor_key_pool SET claimed_at = NULL, claimed_user_id = NULL WHERE id = ?",
    )
    .bind(id)
    .run();
}
