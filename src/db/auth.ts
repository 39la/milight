/**
 * Persistence for OAuth clients, MiAuth tokens, MiAuth sessions, and browser
 * login sessions.
 *
 * Every secret column stores only a hash. Plain values exist only in the
 * response that creates them.
 */

import { and, eq, gt, isNotNull, lte } from "drizzle-orm";

import { orm } from "./client.ts";
import {
  actors,
  apps,
  login_sessions,
  miauth_sessions,
  tokens,
  users,
} from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

export type AppRecord = typeof apps.$inferSelect;

export interface TokenAuthRecord {
  token: typeof tokens.$inferSelect;
  user: typeof users.$inferSelect;
  actor: typeof actors.$inferSelect | null;
}

/**
 * Resolves a MiAuth token and its user/actor in one query.
 *
 * Every authenticated Misskey request used to do token, user, and actor
 * lookups separately. Joining them keeps the hot path to one D1 round trip.
 */
export async function findTokenAuthByHash(
  db: D1Database,
  tokenHash: string,
): Promise<TokenAuthRecord | null> {
  return (
    (await orm(db)
      .select({ token: tokens, user: users, actor: actors })
      .from(tokens)
      .innerJoin(users, eq(tokens.user_id, users.id))
      .leftJoin(actors, eq(actors.user_id, users.id))
      .where(eq(tokens.token_hash, tokenHash))
      .get()) ?? null
  );
}

export async function findUserWithActorById(
  db: D1Database,
  id: string,
): Promise<{
  user: typeof users.$inferSelect;
  actor: typeof actors.$inferSelect | null;
} | null> {
  return (
    (await orm(db)
      .select({ user: users, actor: actors })
      .from(users)
      .leftJoin(actors, eq(actors.user_id, users.id))
      .where(eq(users.id, id))
      .get()) ?? null
  );
}

export async function insertApp(db: D1Database, app: AppRecord): Promise<void> {
  await orm(db).insert(apps).values(parseRow(insertSchemas.app, app));
}

export async function findAppByClientId(
  db: D1Database,
  clientId: string,
): Promise<AppRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(apps)
      .where(eq(apps.client_id, clientId))
      .get()) ?? null
  );
}

export type TokenRecord = typeof tokens.$inferSelect;

export async function insertToken(
  db: D1Database,
  token: TokenRecord,
): Promise<void> {
  await orm(db).insert(tokens).values(parseRow(insertSchemas.token, token));
}

export async function touchToken(
  db: D1Database,
  id: string,
  at: string,
): Promise<void> {
  await orm(db)
    .update(tokens)
    .set({ last_used_at: at })
    .where(eq(tokens.id, id));
}

export type MiauthSessionRecord = typeof miauth_sessions.$inferSelect;

export async function insertMiauthSession(
  db: D1Database,
  session: MiauthSessionRecord,
): Promise<void> {
  await orm(db)
    .insert(miauth_sessions)
    .values(parseRow(insertSchemas.miauthSession, session));
}

export async function findMiauthSession(
  db: D1Database,
  id: string,
): Promise<MiauthSessionRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(miauth_sessions)
      .where(eq(miauth_sessions.id, id))
      .get()) ?? null
  );
}

export async function approveMiauthSession(
  db: D1Database,
  id: string,
  userId: string,
  at: string,
): Promise<void> {
  await orm(db)
    .update(miauth_sessions)
    .set({ user_id: userId, approved_at: at })
    .where(eq(miauth_sessions.id, id));
}

export async function deleteMiauthSession(
  db: D1Database,
  id: string,
): Promise<void> {
  await orm(db).delete(miauth_sessions).where(eq(miauth_sessions.id, id));
}

/**
 * Removes an approved, unexpired session and returns true exactly once.
 * `check` uses this so two concurrent polls cannot mint two tokens.
 */
export async function consumeMiauthSession(
  db: D1Database,
  id: string,
  now: number,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(miauth_sessions)
    .where(
      and(
        eq(miauth_sessions.id, id),
        isNotNull(miauth_sessions.approved_at),
        gt(miauth_sessions.expires_at, now),
      ),
    )
    .returning({ id: miauth_sessions.id });
  return deleted.length === 1;
}

export async function deleteExpiredMiauthSessions(
  db: D1Database,
  now: number,
): Promise<void> {
  await orm(db)
    .delete(miauth_sessions)
    .where(lte(miauth_sessions.expires_at, now));
}

export type LoginSessionRecord = typeof login_sessions.$inferSelect;

export async function insertLoginSession(
  db: D1Database,
  session: LoginSessionRecord,
): Promise<void> {
  await orm(db)
    .insert(login_sessions)
    .values(parseRow(insertSchemas.loginSession, session));
}

export async function findLoginSessionByHash(
  db: D1Database,
  tokenHash: string,
): Promise<LoginSessionRecord | null> {
  return (
    (await orm(db)
      .select()
      .from(login_sessions)
      .where(eq(login_sessions.token_hash, tokenHash))
      .get()) ?? null
  );
}

export async function deleteLoginSession(
  db: D1Database,
  tokenHash: string,
): Promise<void> {
  await orm(db)
    .delete(login_sessions)
    .where(eq(login_sessions.token_hash, tokenHash));
}

export async function deleteExpiredLoginSessions(
  db: D1Database,
  now: number,
): Promise<void> {
  await orm(db)
    .delete(login_sessions)
    .where(lte(login_sessions.expires_at, now));
}
