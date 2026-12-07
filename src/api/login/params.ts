import { isRecord, stringValue } from "../../lib/http.ts";

/**
 * Registration request parameters.
 *
 * These functions extract the shape of passkey requests. Username rules and
 * conflict checks stay in the route/domain.
 */

export interface PasskeyOptionsInput {
  username: string;
  name: string | null;
}

export function parsePasskeyOptionsInput(
  values: Record<string, unknown>,
): PasskeyOptionsInput {
  return {
    username: (stringValue(values, "username") ?? "")
      .replace(/^@/, "")
      .toLowerCase(),
    name: stringValue(values, "name")?.slice(0, 100) ?? null,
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

export function parsePasskeyRegistrationInput(
  values: Record<string, unknown>,
): PasskeyRegistrationInput {
  const challengeId = stringValue(values, "id");
  if (challengeId == null) {
    return { ok: false, reason: "missing_challenge_id" };
  }

  const response = values.response;
  if (!isRecord(response)) {
    return { ok: false, reason: "missing_response" };
  }

  return {
    ok: true,
    challengeId,
    response,
    name: stringValue(values, "name")?.slice(0, 100) ?? null,
  };
}
