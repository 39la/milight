import { eq, sql } from "drizzle-orm";

import { orm } from "./client.ts";
import { actor_keys } from "./schema.ts";

export interface ActorKeyRecord {
  key_type: string;
  public_jwk: string;
  private_jwk: string;
}

export interface NewActorKey {
  key_type: string;
  public_jwk: string;
  private_jwk: string;
  created_at: string;
}

export async function findActorKeys(
  db: D1Database,
  userId: string,
): Promise<ActorKeyRecord[]> {
  return await orm(db)
    .select({
      key_type: actor_keys.key_type,
      public_jwk: actor_keys.public_jwk,
      private_jwk: actor_keys.private_jwk,
    })
    .from(actor_keys)
    .where(eq(actor_keys.user_id, userId))
    .orderBy(
      sql`case ${actor_keys.key_type}
            when 'rsa' then 0
            when 'ed25519' then 1
            else 2
          end`,
    );
}
