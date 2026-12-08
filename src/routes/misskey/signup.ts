import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { readParams } from "../../api/misskey/params.ts";
import { signupSchema, usernameSchema } from "../../api/misskey/schemas.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import { validate } from "../../api/validation.ts";
import { findUserByUsername } from "../../db/tables/users.ts";
import { createLocalActor } from "../../domain/actors.ts";
import { createLocalAccount } from "../../domain/registration.ts";
import { issueAccessToken } from "../../domain/tokens.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import { mePayload } from "./shared.ts";

/**
 * Misskey-compatible registration endpoints.
 *
 * The official client's signup dialog posts a password because Misskey
 * accounts have one. FedifaaS is passkey-only, so the password is accepted for
 * wire compatibility and ignored. The returned token signs the client in; the
 * user can bind a passkey at `/login` afterwards.
 */
export const signupRoutes = new Hono<AppEnv>();

signupRoutes.post("/signup", misskeyJson(signupSchema), async (c) => {
  if (c.env.OPEN_REGISTRATIONS !== "true") {
    return misskeyError(c, "PERMISSION_DENIED", "Registration is closed.", 403);
  }

  const created = await createLocalAccount(
    c.env.DB,
    c.env.USER_KEK,
    c.req.valid("json").username,
  );
  if (!created.ok) {
    if (created.reason === "user_kek_missing") {
      return misskeyError(
        c,
        "INTERNAL_ERROR",
        "USER_KEK is not configured.",
        503,
      );
    }
    return misskeyError(c, "INVALID_PARAM", "Username is already taken.", 400);
  }

  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await createLocalActor(c.env.DB, created.user, origin);
  const token = await issueAccessToken(c.env.DB, created.user.id, [
    "read",
    "write",
    "follow",
    "push",
  ]);
  return c.json({
    ...(await mePayload(c, created.user, created.user.memo, actor, {
      fresh: true,
    })),
    token,
  });
});

signupRoutes.post("/username/available", async (c) => {
  const params = await readParams(c);
  const parsed = validate(usernameSchema, params.username);
  if (!parsed.ok) return c.json({ available: false });
  const user = await findUserByUsername(c.env.DB, parsed.value);
  return c.json({ available: user == null });
});
