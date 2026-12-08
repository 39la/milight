import type { Env } from "../env.ts";

/** Canonical same-origin URL for an uploaded file. */
export function fileUrl(origin: string, id: string): string {
  return `${origin}/files/${encodeURIComponent(id)}`;
}

export function mediaKey(id: string, name: string): string {
  const safe = name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120);
  return `files/${id}/${safe || "file"}`;
}

export async function putMedia(
  env: Env,
  key: string,
  value: Blob | ArrayBuffer | ArrayBufferView | ReadableStream,
  contentType: string,
): Promise<void> {
  await env.MEDIA.put(key, value, {
    httpMetadata: { contentType },
  });
}

export async function getMedia(
  env: Env,
  key: string,
): Promise<R2ObjectBody | null> {
  return await env.MEDIA.get(key);
}

export async function deleteMedia(env: Env, key: string): Promise<void> {
  await env.MEDIA.delete(key);
}
