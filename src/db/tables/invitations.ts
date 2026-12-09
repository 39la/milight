import { and, eq, gt, isNull, or } from "drizzle-orm";

import { orm } from "../client.ts";
import { invitations } from "../schema.ts";

/**
 * Invitation codes for invite-only registration.
 *
 * A usable code is unused and either has no expiry or expires in the future.
 * `consumeInvitation` performs the check and the single-use update in one
 * statement so two concurrent registrations cannot both claim the same code.
 *
 * The operator seeds codes directly with SQL until an operator surface exists.
 */

export type InvitationRecord = typeof invitations.$inferSelect;

function usable(code: string, now: string) {
  return and(
    eq(invitations.code, code),
    isNull(invitations.used_at),
    or(isNull(invitations.expires_at), gt(invitations.expires_at, now)),
  );
}

export async function findUsableInvitation(
  db: D1Database,
  code: string,
  now = new Date().toISOString(),
): Promise<InvitationRecord | null> {
  if (code === "") return null;
  return (
    (await orm(db).select().from(invitations).where(usable(code, now)).get()) ??
    null
  );
}

/**
 * Marks `code` as used. Returns `false` when the code is unknown, already used,
 * or expired.
 */
export async function consumeInvitation(
  db: D1Database,
  code: string,
  now = new Date().toISOString(),
): Promise<boolean> {
  if (code === "") return false;
  const consumed = await orm(db)
    .update(invitations)
    .set({ used_at: now })
    .where(usable(code, now))
    .returning({ code: invitations.code });
  return consumed.length === 1;
}
