import { and, count, desc, eq, gt, isNull, lt, or } from "drizzle-orm";

import { orm } from "../client.ts";
import { idConditions, type PageIds } from "../pagination.ts";
import { invitations } from "../schema.ts";

/**
 * Invitation codes for invite-only registration.
 *
 * A usable code is unused and either has no expiry or expires in the future.
 * `consumeInvitation` performs the check and the single-use update in one
 * statement so two concurrent registrations cannot both claim the same code.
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
    .returning({ id: invitations.id });
  return consumed.length === 1;
}

/** Records the account that consumed an invitation after signup succeeds. */
export async function markInvitationUsedBy(
  db: D1Database,
  code: string,
  userId: string,
): Promise<void> {
  await orm(db)
    .update(invitations)
    .set({ used_by_id: userId })
    .where(and(eq(invitations.code, code), isNull(invitations.used_by_id)));
}

export async function createInvitation(
  db: D1Database,
  input: {
    id: string;
    code: string;
    createdById: string;
    createdAt: string;
    expiresAt: string | null;
  },
): Promise<InvitationRecord> {
  const [row] = await orm(db)
    .insert(invitations)
    .values({
      id: input.id,
      code: input.code,
      created_by_id: input.createdById,
      created_at: input.createdAt,
      expires_at: input.expiresAt,
    })
    .returning();
  if (row == null) throw new Error("failed to create invitation");
  return row;
}

export async function findInvitationById(
  db: D1Database,
  id: string,
): Promise<InvitationRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(invitations)
      .where(eq(invitations.id, id))
      .get()) ?? null
  );
}

export async function deleteInvitationById(
  db: D1Database,
  id: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(invitations)
    .where(eq(invitations.id, id))
    .returning({ id: invitations.id });
  return deleted.length > 0;
}

export async function listInvitationsByCreator(
  db: D1Database,
  userId: string,
  options: PageIds,
): Promise<InvitationRecord[]> {
  return await orm(db)
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.created_by_id, userId),
        ...idConditions(invitations.id, options),
        ...(options.sinceDate == null
          ? []
          : [gt(invitations.created_at, options.sinceDate)]),
        ...(options.untilDate == null
          ? []
          : [lt(invitations.created_at, options.untilDate)]),
      ),
    )
    .orderBy(options.ascending ? invitations.id : desc(invitations.id))
    .limit(options.limit);
}

export async function countInvitationsCreatedSince(
  db: D1Database,
  userId: string,
  since: string,
): Promise<number> {
  const row = await orm(db)
    .select({ total: count() })
    .from(invitations)
    .where(
      and(
        eq(invitations.created_by_id, userId),
        gt(invitations.created_at, since),
      ),
    )
    .get();
  return row?.total ?? 0;
}
