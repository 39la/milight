import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import type { AppEnv } from "../../types.ts";

/**
 * Custom emoji lookup.
 *
 * Custom emoji are not implemented yet, so the collection is genuinely empty.
 * The official client calls `/api/emojis` on every boot and must receive an
 * array instead of a 404.
 */
export const emojiRoutes = new Hono<AppEnv>();

emojiRoutes.post("/emojis", (c) => c.json({ emojis: [] }));
emojiRoutes.get("/emojis", (c) => c.json({ emojis: [] }));

emojiRoutes.post("/emoji", (c) =>
  misskeyError(c, "NO_SUCH_EMOJI", "No such emoji.", 404),
);
emojiRoutes.get("/emoji", (c) =>
  misskeyError(c, "NO_SUCH_EMOJI", "No such emoji.", 404),
);
