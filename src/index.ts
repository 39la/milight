import { app } from "./app.ts";
import type { Env } from "./env.ts";
import { handleQueue } from "./queue.ts";

export { StreamingHub } from "./streaming.ts";

/**
 * Worker entrypoint. Routing lives in `app.ts` / `routes/`, and queue
 * processing lives in `queue.ts`.
 */
export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) =>
    app.fetch(request, env, ctx),

  queue: handleQueue,
} satisfies ExportedHandler<Env>;
