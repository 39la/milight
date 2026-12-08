import {
  consumeMiauthSession,
  deleteMiauthSession,
  findMiauthSession,
  type MiauthSessionRecord,
} from "../db/tables/auth.ts";
import { findUserById, type UserRecord } from "../db/tables/users.ts";

/**
 * Consumes an approved MiAuth session exactly once.
 *
 * The route maps `not_approved` to `{ ok: false }` (Misskey's polling
 * contract) and `not_found` to the namespace's 404.
 */
export type MiauthCheckError = "not_found" | "not_approved";

export type MiauthCheckResult =
  | { ok: true; session: MiauthSessionRecord; user: UserRecord }
  | { ok: false; reason: MiauthCheckError };

export async function consumeMiauthCheck(
  db: D1Database,
  sessionId: string,
  now = Date.now(),
): Promise<MiauthCheckResult> {
  const session = await findMiauthSession(db, sessionId);
  if (session == null || session.expires_at <= now) {
    if (session != null) await deleteMiauthSession(db, sessionId);
    return { ok: false, reason: "not_found" };
  }

  if (session.approved_at == null || session.user_id == null) {
    return { ok: false, reason: "not_approved" };
  }

  const user = await findUserById(db, session.user_id);
  if (user == null) {
    await deleteMiauthSession(db, sessionId);
    return { ok: false, reason: "not_found" };
  }

  // Consume before issuing so only one poll can ever receive a token.
  const consumed = await consumeMiauthSession(db, sessionId, now);
  if (!consumed) return { ok: false, reason: "not_found" };

  return { ok: true, session, user };
}
