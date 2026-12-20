import { WorkersMessageQueue } from "@fedify/cfworkers";

import type { Env } from "./env.ts";

/**
 * Queue consumer for Fedify's outbound deliveries.
 *
 * Fedify wraps tasks in its own envelope; unwrap them and hand the inner task
 * back to the federation instance. Failed unwraps and failed tasks are retried.
 */
export async function handleQueue(
  batch: MessageBatch<unknown>,
  env: Env,
  _ctx: ExecutionContext,
): Promise<void> {
  if (!env.INSTANCE_ORIGIN) {
    console.warn(
      "INSTANCE_ORIGIN is not set; queue processing uses the local fallback origin",
    );
  }
  // Lazy so the HTTP bundle does not need to initialize Fedify until a queued
  // task actually arrives.
  const { buildOutboundFederation } =
    await import("./ap/federation-outbound.ts");
  const fedi = await buildOutboundFederation(env);
  const queue = new WorkersMessageQueue(env.QUEUE);

  for (const message of batch.messages) {
    let result;
    try {
      result = await queue.processMessage(message.body);
    } catch (error) {
      console.error("failed to unwrap queue message", error);
      message.retry();
      continue;
    }

    if (!result.shouldProcess || result.message === undefined) {
      message.retry({ delaySeconds: 10 });
      continue;
    }

    try {
      await fedi.processQueuedTask(env, result.message);
      message.ack();
    } catch (error) {
      console.error("failed to process queued task", error);
      message.retry();
    } finally {
      await result.release?.();
    }
  }
}
