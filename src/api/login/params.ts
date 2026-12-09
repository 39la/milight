import { sValidator } from "@hono/standard-validator";
import * as v from "valibot";

import { usernameSchema } from "../../lib/username.ts";
import { formatStandardIssues } from "../validation.ts";

/**
 * Registration and passkey request schemas.
 *
 * These endpoints are JSON-only browser APIs, so `vValidator` can own both the
 * parse and the 400 response. Conflict checks stay in the route/domain.
 */

const jwkSchema = v.custom<JsonWebKey>(
  (input) =>
    typeof input === "object" && input != null && !Array.isArray(input),
  "Expected a JWK object",
);

/** Client-generated actor keys. The server validates them before storing. */
export const actorKeysSchema = v.object({
  rsa: jwkSchema,
  ed25519: jwkSchema,
});

/** Required when `OPEN_REGISTRATIONS` is not "true". */
const invitationCodeSchema = v.optional(
  v.nullable(v.pipe(v.string(), v.maxLength(200))),
);

export const passkeyOptionsSchema = v.object({
  username: usernameSchema,
  name: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(100)))),
  invitationCode: invitationCodeSchema,
});

export const passkeyRegistrationSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  response: v.record(v.string(), v.unknown()),
  name: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(100)))),
  keys: actorKeysSchema,
  invitationCode: invitationCodeSchema,
});

export const signInOptionsSchema = v.object({
  return_to: v.optional(v.nullable(v.string())),
});

export const signInVerifySchema = v.object({
  id: v.pipe(v.string(), v.minLength(1)),
  response: v.pipe(
    v.record(v.string(), v.unknown()),
    v.check((value) => typeof value.id === "string", "missing response"),
  ),
});

export function loginJson<T extends v.GenericSchema>(schema: T) {
  return sValidator("json", schema, (result, c) => {
    if (!result.success) {
      return c.json(
        { error: formatStandardIssues(result.error)[0] ?? "invalid request" },
        400,
      );
    }
  });
}
