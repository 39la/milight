import { Hono } from "hono";
import type { Context } from "hono";

import { findFileById } from "../db/tables/files.ts";
import { findCustomEmoji } from "../db/tables/emojis.ts";
import { isRasterImageType } from "../lib/image-size.ts";
import { getMedia } from "../lib/media.ts";
import type { AppEnv } from "../types.ts";

/** Same-origin media URLs referenced by `DriveFile.url`. */
export const fileRoutes = new Hono<AppEnv>();

const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
]);

/** Rejects loopback/private targets before the Worker fetches them. */
function isPrivateHost(host: string): boolean {
  const value = host.toLowerCase();
  if (
    value === "localhost" ||
    value.endsWith(".localhost") ||
    value.endsWith(".local") ||
    value === "[::1]" ||
    value === "::1" ||
    value.startsWith("127.") ||
    value.startsWith("10.") ||
    value.startsWith("192.168.") ||
    value.startsWith("169.254.")
  ) {
    return true;
  }
  const match = /^172\.(\d+)\./.exec(value);
  return match != null && Number(match[1]) >= 16 && Number(match[1]) <= 31;
}

/**
 * Misskey's `mediaProxy`: the client rewrites remote images to
 * `/proxy/{variant}.webp?url=...`. Serving a real proxy is required for
 * custom emoji and remote avatars to render at all.
 */
fileRoutes.get("/proxy/:variant", async (c) => {
  const raw = c.req.query("url");
  if (raw == null || raw === "" || raw.length > 2_048) {
    return c.json({ error: "invalid url" }, 400);
  }
  let target: URL;
  try {
    target = new URL(raw);
  } catch {
    return c.json({ error: "invalid url" }, 400);
  }
  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    target.username !== "" ||
    target.password !== "" ||
    isPrivateHost(target.hostname)
  ) {
    return c.json({ error: "invalid url" }, 400);
  }

  const response = await fetch(target, {
    headers: { accept: "image/*" },
    cf: { cacheEverything: true, cacheTtl: 86_400 },
  });
  if (!response.ok) return c.notFound();
  const contentType = (response.headers.get("content-type") ?? "")
    .split(";")[0]!
    .trim()
    .toLowerCase();
  if (!IMAGE_TYPES.has(contentType)) return c.notFound();
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > 10 * 1024 * 1024) return c.notFound();

  return new Response(response.body, {
    headers: {
      "content-type": contentType,
      "cache-control": "public, max-age=86400",
      ...(length > 0 ? { "content-length": String(length) } : {}),
    },
  });
});

/** Deterministic SVG fallback for accounts without an uploaded avatar. */
fileRoutes.get("/identicon/:x", (c) => {
  const seed = c.req.param("x") ?? "";
  let hash = 2166136261;
  for (const char of seed) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  const hue = Math.abs(hash) % 360;
  const cells: string[] = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      if ((hash >>> ((x + y * 3) % 30)) & 1) {
        cells.push(`<rect x="${x}" y="${y}" width="1" height="1"/>`);
        cells.push(`<rect x="${4 - x}" y="${y}" width="1" height="1"/>`);
      }
    }
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 5 5" shape-rendering="crispEdges">` +
    `<rect width="5" height="5" fill="hsl(${hue} 45% 88%)"/>` +
    `<g fill="hsl(${hue} 55% 42%)">${cells.join("")}</g>` +
    `</svg>`;
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": "inline",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
});

async function serve(c: Context<AppEnv>) {
  const id = c.req.param("id");
  if (id == null) return c.notFound();
  const file = await findFileById(c.env.DB, id);
  if (file == null) return c.notFound();
  const object = await getMedia(c.env, file.key);
  if (object == null) return c.notFound();

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  const raster = isRasterImageType(file.type);
  // Files uploaded before raster-only validation may be SVG or another
  // scriptable type. Serve anything unverified as an attachment so it can
  // never execute on the instance origin.
  headers.set("content-type", raster ? file.type : "application/octet-stream");
  headers.set("content-disposition", raster ? "inline" : "attachment");
  headers.set(
    "content-security-policy",
    "default-src 'none'; sandbox; base-uri 'none'; form-action 'none'",
  );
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
