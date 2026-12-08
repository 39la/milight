import { batch, orm } from "../client.ts";
import { actor_keys, users } from "../schema.ts";
import type { NewActorKey } from "../tables/keys.ts";
import type { NewUser, UserRecord } from "../tables/users.ts";

export async function insertUserWithKeys(
  db: D1Database,
  user: NewUser,
  keys: NewActorKey[],
): Promise<UserRecord> {
  const client = orm(db);
  const statements = [
    client.insert(users).values(user).returning(),
    ...keys.map((key) =>
      client.insert(actor_keys).values({
        user_id: user.id,
        key_type: key.key_type,
        public_jwk: key.public_jwk,
        private_jwk: key.private_jwk,
        created_at: key.created_at,
      }),
    ),
  ];
  const results = (await batch(
    db,
    statements as [
      (typeof statements)[number],
      ...(typeof statements)[number][],
    ],
  )) as [UserRecord[], ...unknown[]];
  const inserted = results[0][0];
  if (inserted == null) throw new Error("failed to insert the user");
  return inserted;
}
