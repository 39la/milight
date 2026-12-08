import type { StandardSchemaV1 } from "@standard-schema/spec";
import * as v from "valibot";

/**
 * Small wrapper around Valibot so routes share one error shape.
 *
 * Only the first issue is reported: Misskey's error envelope has a single
 * message, and showing the offending field path is more useful than a wall of
 * text. The full issues are still available to callers that need them.
 */

export type ValidationSuccess<T> = { ok: true; value: T };
export type ValidationFailure = {
  ok: false;
  message: string;
  issues: string[];
};
export type ValidationResult<T> = ValidationSuccess<T> | ValidationFailure;

function issuePath(issue: v.BaseIssue<unknown>): string {
  if (issue.path == null || issue.path.length === 0) return "";
  return issue.path.map((item) => String(item.key)).join(".");
}

export function formatIssues(
  issues: readonly v.BaseIssue<unknown>[],
): string[] {
  return issues.map((issue) => {
    const path = issuePath(issue);
    return path === "" ? issue.message : `${path}: ${issue.message}`;
  });
}

/**
 * Formats Standard Schema issues (the shape `@hono/standard-validator`
 * produces). Path segments are either a property key or `{ key }`.
 */
export function formatStandardIssues(
  issues: readonly StandardSchemaV1.Issue[],
): string[] {
  return issues.map((issue) => {
    const path = (issue.path ?? [])
      .map((segment) =>
        typeof segment === "object" && segment !== null && "key" in segment
          ? String(segment.key)
          : String(segment),
      )
      .join(".");
    return path === "" ? issue.message : `${path}: ${issue.message}`;
  });
}

export function validate<TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
): ValidationResult<v.InferOutput<TSchema>> {
  const result = v.safeParse(schema, input);
  if (result.success) {
    return { ok: true, value: result.output };
  }
  const issues = formatIssues(result.issues);
  return {
    ok: false,
    message: issues[0] ?? "Invalid request parameters.",
    issues,
  };
}
