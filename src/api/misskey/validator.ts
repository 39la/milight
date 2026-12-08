import { sValidator } from "@hono/standard-validator";
import type { StandardSchemaV1 } from "@standard-schema/spec";
import type { Context } from "hono";
import * as v from "valibot";

import type { AppEnv } from "../../types.ts";
import { formatStandardIssues } from "../validation.ts";
import { misskeyError } from "./errors.ts";

/**
 * `@hono/standard-validator` adapters for the Misskey facade.
 *
 * Misskey clients post JSON bodies; a few endpoints also accept the same
 * fields as query parameters for GET. Both adapters share one error shape so
 * validation failures look like every other Misskey error.
 */
function invalid(issues: readonly StandardSchemaV1.Issue[]): string {
  return formatStandardIssues(issues)[0] ?? "Invalid request parameters.";
}

function errorFor(
  c: Context<AppEnv>,
  issues: readonly StandardSchemaV1.Issue[],
): Response {
  return misskeyError(c, "INVALID_PARAM", invalid(issues), 400);
}

export function misskeyJson<T extends v.GenericSchema>(schema: T) {
  return sValidator("json", schema, (result, c) => {
    if (!result.success) {
      return errorFor(c as Context<AppEnv>, result.error);
    }
  });
}

export function misskeyQuery<T extends v.GenericSchema>(schema: T) {
  return sValidator("query", schema, (result, c) => {
    if (!result.success) {
      return errorFor(c as Context<AppEnv>, result.error);
    }
  });
}
