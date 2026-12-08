import { Hono } from "hono";
import { ulid } from "ulid";

import { misskeyError } from "../../api/misskey/errors.ts";
import { presentDriveFile } from "../../api/misskey/present.ts";
import { readParams } from "../../api/misskey/params.ts";
import {
  driveFileIdSchema,
  driveUploadSchema,
} from "../../api/misskey/schemas.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import { validate } from "../../api/validation.ts";
import {
  deleteFileById,
  findFileById,
  insertFile,
  listFilesByUser,
} from "../../db/tables/files.ts";
import { imageSize } from "../../lib/image-size.ts";
import { deleteMedia, fileUrl, mediaKey, putMedia } from "../../lib/media.ts";
import type { AppEnv } from "../../types.ts";
import { requireAuth, requireWriteAuth, requireWriteScope } from "./shared.ts";

/** Workers Free CPU is tight; keep uploads bounded and image-only for now. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function inferType(name: string, type: string): string {
  if (type !== "") return type;
  const ext = name.toLowerCase().split(".").pop();
  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "gif":
      return "image/gif";
    case "webp":
      return "image/webp";
    case "avif":
      return "image/avif";
    case "svg":
      return "image/svg+xml";
    default:
      return "application/octet-stream";
  }
}

export const driveRoutes = new Hono<AppEnv>();

driveRoutes.post("/drive/files/create", async (c) => {
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return misskeyError(c, "INVALID_PARAM", "multipart/form-data is required.");
  }

  const params: Record<string, unknown> = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string") params[key] = value;
  }
  const auth = await requireWriteAuth(c, params);
  if (auth instanceof Response) return auth;

  const file = form.get("file");
  if (!(file instanceof File)) {
    return misskeyError(c, "INVALID_PARAM", "file is required.");
  }
  if (file.size > MAX_FILE_BYTES) {
    return misskeyError(c, "INVALID_PARAM", "File is too large.", 413);
  }

  const parsed = validate(driveUploadSchema, params);
  if (!parsed.ok) {
    return misskeyError(c, "INVALID_PARAM", parsed.message);
  }
  const name = (parsed.value.name ?? file.name ?? "file").slice(0, 255);
  const type = inferType(name, file.type);
  if (!type.startsWith("image/")) {
    return misskeyError(c, "INVALID_PARAM", "Only images are supported.", 400);
  }

  const id = ulid();
  const key = mediaKey(id, name);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const size = imageSize(bytes);
  await putMedia(c.env, key, bytes, type);
  try {
    const record = await insertFile(c.env.DB, {
      id,
      userId: auth.user.id,
      name,
      type,
      size: file.size,
      key,
      url: fileUrl(auth.origin, id),
      isSensitive: parsed.value.isSensitive ?? false,
      caption: parsed.value.comment ?? null,
      width: size?.width ?? null,
      height: size?.height ?? null,
      createdAt: new Date().toISOString(),
    });
    return c.json(presentDriveFile(record));
  } catch (error) {
    await deleteMedia(c.env, key);
    throw error;
  }
});

driveRoutes.post(
  "/drive/files/show",
  misskeyJson(driveFileIdSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const file = await findFileById(c.env.DB, c.req.valid("json").fileId);
    if (file == null || file.user_id !== session.user.id) {
      return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
    }
    return c.json(presentDriveFile(file));
  },
);

driveRoutes.post("/drive/files", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const limit = Math.min(Math.max(Number(params.limit ?? 20) || 20, 1), 100);
  const files = await listFilesByUser(c.env.DB, session.user.id, limit);
  return c.json(files.map(presentDriveFile));
});

driveRoutes.post(
  "/drive/files/delete",
  misskeyJson(driveFileIdSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;

    const file = await findFileById(c.env.DB, c.req.valid("json").fileId);
    if (file == null || file.user_id !== session.user.id) {
      return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
    }
    await deleteFileById(c.env.DB, file.id);
    await deleteMedia(c.env, file.key);
    return c.json({});
  },
);
