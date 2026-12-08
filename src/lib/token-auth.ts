import type { Context } from "hono";

import type { ActorRecord } from "../db/tables/actors.ts";
import {
  findTokenAuthByHash,
  findUserWithActorById,
  touchToken,
} from "../db/tables/auth.ts";
import type { UserRecord } from "../db/tables/users.ts";
import type { Env } from "../env.ts";
import type { AppEnv } from "../types.ts";
import { hashToken } from "./crypto.ts";
import { validateOAuthToken } from "./oauth.ts";
import { resolveOrigin } from "./origin.ts";
import { splitScopes } from "./scopes.ts";

/**
 * Bearer-token authentication for the API facades.
 *
 * OAuth tokens live in `OAUTH_KV`; Misskey tokens are rows in D1. The two
 * formats are distinguishable without a lookup: OAuth tokens are
 * `userId:grantId:secret`, while Misskey tokens are plain base64url.
 */

/** Avoid a D1 write on every authenticated request. */
const TOKEN_TOUCH_INTERVAL_MS = 60 * 1000;

export interface AuthSession {
  user: UserRecord;
  /** Local actor for the user, when it already exists. */
  actor: ActorRecord | null;
  /**
   * OAuth client that requested this token. `null` for Misskey tokens, which
   * have no application registration.
   */
  clientId: string | null;
  /** Granted scopes in the server's own vocabulary. */
  scope: string[];
}

/** Reads only `Authorization: Bearer`, never the admin setup-token header. */
export function authorizationBearer(request: Request): string | null {
  const value = request.headers.get("authorization");
  if (value?.toLowerCase().startsWith("bearer ")) {
    return value.slice("bearer ".length).trim() || null;
  }
  return null;
}

/**
 * Resolves a raw access token to its owner, or null when inactive.
 *
 * OAuth tokens live in `OAUTH_KV`; Misskey tokens are rows in `tokens`. The
 * colon count discriminates the two without hitting KV for Misskey requests.
 */
export async function authenticateToken(
  env: Env,
  origin: string,
  rawToken: string,
): Promise<AuthSession | null> {
  if (rawToken.split(":").length === 3) {
    const validated = await validateOAuthToken(env, origin, rawToken);
    if (validated == null) return null;
    const auth = await findUserWithActorById(env.DB, validated.userId);
    if (auth == null) return null;
    return {
      user: auth.user,
      actor: auth.actor,
      clientId: validated.clientId,
      scope: validated.scope,
    };
  }

  const tokenHash = await hashToken(rawToken);
  const auth = await findTokenAuthByHash(env.DB, tokenHash);
  if (auth == null) return null;

  const now = Date.now();
  const lastUsed =
    auth.token.last_used_at == null ? 0 : Date.parse(auth.token.last_used_at);
  if (now - lastUsed >= TOKEN_TOUCH_INTERVAL_MS) {
    await touchToken(env.DB, auth.token.id, new Date(now).toISOString());
  }

  return {
    user: auth.user,
    actor: auth.actor,
    clientId: null,
    scope: splitScopes(auth.token.scopes),
  };
}

/** Bearer authentication from the `Authorization` header. */
export async function authenticateRequest(
  c: Context<AppEnv>,
): Promise<AuthSession | null> {
  const raw = authorizationBearer(c.req.raw);
  if (raw == null) return null;
  return await authenticateToken(c.env, resolveOrigin(c.env, c.req.raw), raw);
}

/**
 * Misskey clients put the token in the JSON `i` field. Accept a Bearer header
 * too so shared tooling can call the same endpoints.
 */
export async function authenticateMisskey(
  c: Context<AppEnv>,
  params: Record<string, unknown>,
): Promise<AuthSession | null> {
  const fromBody = typeof params.i === "string" ? params.i.trim() : "";
  const raw = fromBody !== "" ? fromBody : authorizationBearer(c.req.raw);
  if (raw == null) return null;
  return await authenticateToken(c.env, resolveOrigin(c.env, c.req.raw), raw);
}
