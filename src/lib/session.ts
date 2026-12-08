import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";

import {
  deleteLoginSession,
  findLoginSessionByHash,
  insertLoginSession,
} from "../db/tables/auth.ts";
import { findUserById, type UserRecord } from "../db/tables/users.ts";
import type { AppEnv } from "../types.ts";
import { generateToken, hashToken } from "./crypto.ts";

/**
 * Browser session used only by the OAuth and MiAuth consent pages.
 *
 * API requests authenticate with bearer tokens, never this cookie.
 */

export const SESSION_COOKIE = "fedifaas_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function cookieOptions(origin: string) {
  return {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: new URL(origin).protocol === "https:",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

/** Issues a browser session and sets its cookie. */
export async function createLoginSession(
  c: Context<AppEnv>,
  userId: string,
  origin: string,
  now = Date.now(),
): Promise<void> {
  const raw = generateToken();
  await insertLoginSession(c.env.DB, {
    token_hash: await hashToken(raw),
    user_id: userId,
    expires_at: now + SESSION_TTL_MS,
    created_at: new Date(now).toISOString(),
  });
  setCookie(c, SESSION_COOKIE, raw, cookieOptions(origin));
}

/** Returns the browser session's user, expiring stale rows opportunistically. */
export async function currentLoginUser(
  c: Context<AppEnv>,
): Promise<UserRecord | null> {
  const raw = getCookie(c, SESSION_COOKIE);
  if (raw == null || raw === "") return null;

  const tokenHash = await hashToken(raw);
  const session = await findLoginSessionByHash(c.env.DB, tokenHash);
  if (session == null) return null;
  if (session.expires_at <= Date.now()) {
    await deleteLoginSession(c.env.DB, tokenHash);
    return null;
  }
  return await findUserById(c.env.DB, session.user_id);
}
