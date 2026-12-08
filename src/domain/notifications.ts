import { publishNotification } from "../api/streaming.ts";
import {
  insertNotification,
  insertNotifications,
  type NewNotification,
  type NotificationRecord,
} from "../db/tables/notifications.ts";
import type { Env } from "../env.ts";

/**
 * Persist a notification and push it to the recipient's `main` stream.
 *
 * The insert is the source of truth; a streaming failure is logged inside
 * `publishNotification` and must not fail the API call that caused it.
 */
export async function createNotification(
  env: Env,
  input: NewNotification,
): Promise<NotificationRecord> {
  const row = await insertNotification(env.DB, input);
  await publishNotification(env, row);
  return row;
}

/** Inserts a batch of notifications and publishes each one. */
export async function createNotifications(
  env: Env,
  inputs: NewNotification[],
): Promise<NotificationRecord[]> {
  const rows = await insertNotifications(env.DB, inputs);
  for (const row of rows) await publishNotification(env, row);
  return rows;
}
