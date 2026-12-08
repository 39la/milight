import { Hono } from "hono";
import type { Context } from "hono";

import { loadMisskeyCounts } from "../../domain/accounts.ts";
import {
  isValidSessionId,
  parseMiauthSessionInput,
} from "../../api/miauth/params.ts";
import {
  misskeyError,
  misskeyUnknownEndpoint,
} from "../../api/misskey/errors.ts";
import { serializeUser } from "../../api/misskey/serializers.ts";
import {
  approveMiauthSession,
  deleteMiauthSession,
  findMiauthSession,
  insertMiauthSession,
  type MiauthSessionRecord,
} from "../../db/tables/auth.ts";
import { ensureLocalActor } from "../../domain/actors.ts";
import {
  consumeMiauthCheck,
  type MiauthCheckError,
} from "../../domain/miauth.ts";
import { issueAccessToken } from "../../domain/tokens.ts";
import { currentLoginUser } from "../../lib/session.ts";
import { parseConsentAction } from "../../lib/consent.ts";
import { readRequestObject } from "../../lib/http.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import { assertNever } from "../../lib/errors.ts";
import type { AppEnv } from "../../types.ts";
import { renderMessage, renderMiAuthConsent } from "../../ui/consent.ts";
import { renderSignInPage } from "../../ui/passkey.ts";

/**
 * MiAuth.
 *
 * A Misskey client invents a session UUID and opens `/miauth/:session` with
 * `name`, `callback`, and `permission` query parameters. After the user signs
 * in and approves, the browser is redirected to the callback with
 * `?session=<id>`, and the client exchanges that one-time session at
 * `/api/miauth/:session/check`.
 */

const MIAUTH_TTL_MS = 10 * 60 * 1000;

function notFoundPage(c: Context<AppEnv>) {
  return renderMessage(
    c,
    {
      title: "MiAuth session not found",
      message: "This MiAuth session does not exist or has expired.",
    },
    404,
  );
}

function renderConsent(
  c: Context<AppEnv>,
  sessionId: string,
  appName: string,
  scopes: string,
  username: string,
) {
  return renderMiAuthConsent(c, {
    appName,
    username,
    scopes: scopes.split(/\s+/).filter((scope) => scope !== ""),
    sessionId,
  });
}

/**
 * Loads the session or creates it from the query parameters on first visit.
 * Returns null for an expired or malformed session.
 */
async function loadOrCreateSession(
  c: Context<AppEnv>,
  sessionId: string,
  values: Record<string, unknown>,
): Promise<MiauthSessionRecord | null> {
  if (!isValidSessionId(sessionId)) return null;

  const now = Date.now();
  const existing = await findMiauthSession(c.env.DB, sessionId);
  if (existing != null) {
    if (existing.expires_at <= now) {
      await deleteMiauthSession(c.env.DB, sessionId);
      return null;
    }
    return existing;
  }

  const input = parseMiauthSessionInput(values);
  const session: MiauthSessionRecord = {
    id: sessionId,
    app_name: input.appName,
    callback: input.callback,
    scopes: input.scopes,
    user_id: null,
    approved_at: null,
    expires_at: now + MIAUTH_TTL_MS,
    created_at: new Date(now).toISOString(),
  };

  try {
    await insertMiauthSession(c.env.DB, session);
    return session;
  } catch {
    // Two browsers (or a retry) may race to create the same session. The
    // second insert loses; read the winner instead of failing the page.
    return await findMiauthSession(c.env.DB, sessionId);
  }
}

function miauthCheckError(
  c: Context<AppEnv>,
  error: MiauthCheckError,
): Response {
  switch (error) {
    case "not_approved":
      return c.json({ ok: false });
    case "not_found":
      return misskeyError(c, "NO_SUCH_SESSION", "No such session.", 404);
    default:
      return assertNever(error);
  }
}

/**
 * MiAuth check endpoint, mounted at `/api/miauth`.
 */
export const miauthApiRoutes = new Hono<AppEnv>();

miauthApiRoutes.post("/:session/check", async (c) => {
  const sessionId = c.req.param("session");
  if (!isValidSessionId(sessionId)) {
    return misskeyError(c, "NO_SUCH_SESSION", "No such session.", 404);
  }

  const now = Date.now();
  const result = await consumeMiauthCheck(c.env.DB, sessionId, now);
  if (!result.ok) return miauthCheckError(c, result.reason);

  const { session, user } = result;
  const token = await issueAccessToken(
    c.env.DB,
    user.id,
    session.scopes.split(/\s+/).filter((scope) => scope !== ""),
    now,
  );

  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, user, origin);
  return c.json({
    ok: true,
    token,
    user: serializeUser(actor, await loadMisskeyCounts(c.env.DB, actor.id)),
  });
});

miauthApiRoutes.all("*", misskeyUnknownEndpoint);

/**
 * MiAuth consent page, mounted at `/miauth`.
 */
export const miauthRoutes = new Hono<AppEnv>();

miauthRoutes.get("/:session", async (c) => {
  const sessionId = c.req.param("session");
  const values = await readRequestObject(c);
  const session = await loadOrCreateSession(c, sessionId, values);
  if (session == null) return notFoundPage(c);

  const appName = session.app_name ?? "An application";
  if (session.approved_at != null) {
    return renderMessage(c, {
      title: "Already authorized",
      message: `${appName} has already been authorized for this session. Return to the application.`,
    });
  }

  const user = await currentLoginUser(c);
  if (user == null) {
    const url = new URL(c.req.url);
    return renderSignInPage(c, appName, `${url.pathname}${url.search}`);
  }
  return renderConsent(c, sessionId, appName, session.scopes, user.username);
});

miauthRoutes.post("/:session", async (c) => {
  const sessionId = c.req.param("session");
  const values = await readRequestObject(c);
  if (!isValidSessionId(sessionId)) return notFoundPage(c);

  const session = await findMiauthSession(c.env.DB, sessionId);
  if (session == null || session.expires_at <= Date.now()) {
    if (session != null) await deleteMiauthSession(c.env.DB, sessionId);
    return notFoundPage(c);
  }

  const appName = session.app_name ?? "An application";
  if (session.approved_at != null) {
    return renderMessage(c, {
      title: "Already authorized",
      message: `${appName} has already been authorized for this session.`,
    });
  }

  const action = parseConsentAction(values);

  const user = await currentLoginUser(c);
  if (user == null) {
    return c.redirect(`/miauth/${encodeURIComponent(sessionId)}`, 303);
  }

  if (action == null) {
    return renderConsent(c, sessionId, appName, session.scopes, user.username);
  }

  if (action === "deny") {
    return renderMessage(c, {
      title: "Access denied",
      message: `${appName} was not authorized.`,
    });
  }

  await approveMiauthSession(
    c.env.DB,
    sessionId,
    user.id,
    new Date().toISOString(),
  );

  if (session.callback == null) {
    return renderMessage(c, {
      title: "Authorized",
      message: `${appName} can now finish signing in.`,
      details: [["Session", sessionId]],
    });
  }

  const callback = new URL(session.callback);
  callback.searchParams.set("session", sessionId);
  return c.redirect(callback.toString(), 302);
});
