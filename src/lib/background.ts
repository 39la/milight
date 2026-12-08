import type { Context } from "hono";

import type { AppEnv } from "../types.ts";

/**
 * Runs a non-critical task after the response when the runtime allows it.
 *
 * In Workers, `waitUntil` keeps streaming publishes, ActivityPub delivery,
 * and notification inserts off the response path. Under `app.request` (tests)
 * there is no execution context, so the task is awaited instead and existing
 * assertions keep seeing the side effects.
 */
export type Background = (
  task: () => Promise<unknown>,
  label?: string,
) => Promise<void>;

export function requestBackground(c: Context<AppEnv>): Background {
  return async (task, label = "background task") => {
    const promise = Promise.resolve()
      .then(task)
      .catch((error: unknown) => {
        console.error(`${label} failed`, { error });
      });
    try {
      c.executionCtx.waitUntil(promise);
    } catch {
      await promise;
    }
  };
}

/** Uses the request background when provided, otherwise runs inline. */
export async function runWithBackground(
  background: Background | undefined,
  task: () => Promise<unknown>,
  label?: string,
): Promise<void> {
  if (background != null) {
    await background(task, label);
    return;
  }
  await task();
}
