import { ulid } from "ulid";

import { insertToken } from "../db/tables/auth.ts";
import { generateToken, hashToken, tokenPrefix } from "../lib/crypto.ts";

/**
 * Access tokens handed to Misskey clients.
 *
 * Both MiAuth and the passkey sign-in flow end with the same artifact: an
 * opaque bearer token whose hash is stored in D1 and whose scopes are checked
 * by the route helpers. Keeping issuance in one place makes sure the two login
 * paths cannot drift apart.
 */
export async function issueAccessToken(
  db: D1Database,
  userId: string,
  scopes: readonly string[],
  now = Date.now(),
): Promise<string> {
  const token = generateToken();
  await insertToken(db, {
    id: ulid(),
    user_id: userId,
    app_id: null,
    kind: "access",
    token_hash: await hashToken(token),
    token_prefix: tokenPrefix(token),
    scopes: scopes.join(" "),
    expires_at: null,
    last_used_at: null,
    revoked_at: null,
    created_at: new Date(now).toISOString(),
  });
  return token;
}
