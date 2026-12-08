import * as v from "valibot";

/**
 * Local account names.
 *
 * Misskey's signup dialog accepts uppercase input, so the schema normalizes
 * before validating. The stored/returned form is always lowercase.
 */

export const USERNAME_PATTERN = /^[a-z0-9_]{1,30}$/;

export const usernameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.transform((value) => value.replace(/^@/, "").toLowerCase()),
  v.regex(USERNAME_PATTERN),
);
