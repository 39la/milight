import { Hono } from "hono";
import type { Context } from "hono";

import { findFileById } from "../db/tables/files.ts";
import { findCustomEmoji } from "../db/tables/emojis.ts";
import { getMedia } from "../lib/media.ts";
import type { AppEnv } from "../types.ts";

/** Same-origin media URLs referenced by `DriveFile.url`. */
export const fileRoutes = new Hono<AppEnv>();

async function serve(c: Context<AppEnv>) {
  const id = c.req.param("id");
  if (id == null) return c.notFound();
  const file = await findFileById(c.env.DB, id);
  if (file == null) return c.notFound();
  const object = await getMedia(c.env, file.key);
  if (object == null) return c.notFound();

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (file.type !== "") headers.set("content-type", file.type);
  headers.set("content-length", String(object.size));
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "public, max-age=31536000, immutable");
  return new Response(object.body, { headers });
}

fileRoutes.get("/files/:id", serve);
fileRoutes.get("/files/:id/:name", serve);

fileRoutes.get("/emoji/:name", async (c) => {
  const name = (c.req.param("name") ?? "").replaceAll(":", "");
  const emoji = await findCustomEmoji(c.env.DB, name);
  if (emoji == null) return c.notFound();
  return c.redirect(emoji.url, 302);
});
