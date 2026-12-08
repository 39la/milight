import * as v from "valibot";

import { isRecord } from "../../lib/http.ts";

/**
 * Registration request parameters.
 *
 * These functions only extract shape. Username rules and conflict checks stay
 * in the route/domain.
 */

const passkeyOptionsSchema = v.object({
  username: v.optional(v.string(), ""),
  name: v.optional(v.nullable(v.string())),
});

export interface PasskeyOptionsInput {
  username: string;
  name: string | null;
}

export function parsePasskeyOptionsInput(
  values: Record<string, unknown>,
): PasskeyOptionsInput {
  const parsed = v.safeParse(passkeyOptionsSchema, values);
  const input = parsed.success ? parsed.output : { username: "", name: null };
  return {
    username: input.username.replace(/^@/, "").toLowerCase(),
    name: input.name == null ? null : input.name.slice(0, 100),
  };
}

export type PasskeyRegistrationInputError =
  | "missing_challenge_id"
  | "missing_response";

export type PasskeyRegistrationInput =
  | {
      ok: true;
      challengeId: string;
      response: Record<string, unknown>;
      name: string | null;
    }
  | { ok: false; reason: PasskeyRegistrationInputError };

const passkeyRegistrationSchema = v.object({
  id: v.optional(v.string()),
  response: v.optional(v.unknown()),
  name: v.optional(v.nullable(v.string())),
});

export function parsePasskeyRegistrationInput(
  values: Record<string, unknown>,
): PasskeyRegistrationInput {
  const parsed = v.safeParse(passkeyRegistrationSchema, values);
  const input = parsed.success ? parsed.output : {};
  if (input.id == null || input.id === "") {
    return { ok: false, reason: "missing_challenge_id" };
  }
  if (!isRecord(input.response)) {
    return { ok: false, reason: "missing_response" };
  }
  return {
    ok: true,
    challengeId: input.id,
    response: input.response,
    name: input.name == null ? null : input.name.slice(0, 100),
  };
}
