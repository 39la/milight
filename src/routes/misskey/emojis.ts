import { Hono } from "hono";
import type { Context } from "hono";
import { ulid } from "ulid";

import { misskeyError } from "../../api/misskey/errors.ts";
import { readParams } from "../../api/misskey/params.ts";
import { emojiAddSchema, emojiNameSchema } from "../../api/misskey/schemas.ts";
import { validate } from "../../api/validation.ts";
import {
  deleteCustomEmoji,
  findCustomEmoji,
  listCustomEmojis,
  updateCustomEmoji,
  upsertCustomEmoji,
  type EmojiWithUrl,
} from "../../db/emojis.ts";
import { findFileById, insertFile } from "../../db/files.ts";
import type { AuthSession } from "../../lib/auth.ts";
import { stringValue, booleanValue } from "../../lib/http.ts";
import { fileUrl, getMedia, mediaKey, putMedia } from "../../lib/media.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import { requireAuth } from "./shared.ts";

/**
 * Custom emoji.
 *
 * The public `emojis` collection is what makes `:name:` render in notes and
 * reactions. The admin endpoints mirror the subset of Misskey's API the
 * official emoji manager uses (add/list/delete).
 */
export const emojiRoutes = new Hono<AppEnv>();

function presentEmoji(emoji: EmojiWithUrl): Record<string, unknown> {
  return {
    name: emoji.name,
    host: null,
    url: emoji.url,
    category: emoji.category,
    aliases: emoji.aliases,
    license: emoji.license,
    isSensitive: emoji.is_sensitive === 1,
    localOnly: emoji.local_only === 1,
    roleIdsThatCanBeUsedThisEmojiAsReaction: emoji.role_ids,
  };
}

function presentAdminEmoji(emoji: EmojiWithUrl): Record<string, unknown> {
  return {
    ...presentEmoji(emoji),
    id: emoji.name,
    publicUrl: emoji.url,
    originalUrl: emoji.url,
    type: emoji.type,
    updatedAt: emoji.created_at,
  };
}

async function requireAdmin(
  c: Context<AppEnv>,
  params: Record<string, unknown>,
): Promise<AuthSession | Response> {
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  if (session.user.is_admin !== 1) {
    return misskeyError(c, "PERMISSION_DENIED", "Permission denied.", 403);
  }
  return session;
}

function normalizeAliases(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string");
  }
  if (typeof value === "string") {
    return value.split(/[\s,]+/).filter((item) => item !== "");
  }
  return [];
}

emojiRoutes.post("/emojis", async (c) =>
  c.json({ emojis: (await listCustomEmojis(c.env.DB)).map(presentEmoji) }),
);
emojiRoutes.get("/emojis", async (c) =>
  c.json({ emojis: (await listCustomEmojis(c.env.DB)).map(presentEmoji) }),
);

emojiRoutes.post("/emoji", async (c) => {
  const params = await readParams(c);
  const name = typeof params.name === "string" ? params.name : null;
  if (name == null) return c.json({ emojis: [] });
  const emoji = await findCustomEmoji(c.env.DB, name);
  return c.json({ emojis: emoji == null ? [] : [presentEmoji(emoji)] });
});
emojiRoutes.get("/emoji", async (c) => {
  const params = await readParams(c);
  const name = typeof params.name === "string" ? params.name : null;
  if (name == null) return c.json({ emojis: [] });
  const emoji = await findCustomEmoji(c.env.DB, name);
  return c.json({ emojis: emoji == null ? [] : [presentEmoji(emoji)] });
});

emojiRoutes.post("/admin/emoji/add", async (c) => {
  const params = await readParams(c);
  const session = await requireAdmin(c, params);
  if (session instanceof Response) return session;

  const parsed = validate(emojiAddSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const file = await findFileById(c.env.DB, parsed.value.fileId);
  if (file == null) {
    return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
  }
  const name = parsed.value.name.replaceAll(":", "");
  const emoji = await upsertCustomEmoji(c.env.DB, {
    name,
    fileId: file.id,
    category: parsed.value.category ?? null,
    aliases: normalizeAliases(parsed.value.aliases).map((alias) =>
      alias.replaceAll(":", ""),
    ),
    license: parsed.value.license ?? null,
    isSensitive: parsed.value.isSensitive ?? false,
    localOnly: parsed.value.localOnly ?? false,
    roleIds: parsed.value.roleIdsThatCanBeUsedThisEmojiAsReaction ?? [],
    createdAt: new Date().toISOString(),
  });
  return c.json(presentEmoji({ ...emoji, url: file.url, type: file.type }));
});

emojiRoutes.post("/admin/emoji/update", async (c) => {
  const params = await readParams(c);
  const session = await requireAdmin(c, params);
  if (session instanceof Response) return session;

  const currentName = stringValue(params, "id") ?? stringValue(params, "name");
  if (currentName == null) {
    return misskeyError(c, "INVALID_PARAM", "id or name is required.");
  }
  const parsedCurrent = validate(
    emojiNameSchema,
    currentName.replaceAll(":", ""),
  );
  if (!parsedCurrent.ok) {
    return misskeyError(c, "INVALID_PARAM", parsedCurrent.message);
  }
  const requestedName = stringValue(params, "name");
  const nextName =
    requestedName == null
      ? undefined
      : validate(emojiNameSchema, requestedName.replaceAll(":", ""));
  if (nextName != null && !nextName.ok) {
    return misskeyError(c, "INVALID_PARAM", nextName.message);
  }

  const fileId = stringValue(params, "fileId");
  if (fileId != null) {
    const file = await findFileById(c.env.DB, fileId);
    if (file == null) {
      return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
    }
  }

  const rawCategory = params.category;
  const category =
    rawCategory === undefined
      ? undefined
      : rawCategory == null
        ? null
        : typeof rawCategory === "string"
          ? rawCategory
          : undefined;
  const aliases =
    params.aliases === undefined ? undefined : normalizeAliases(params.aliases);
  const license =
    params.license === undefined
      ? undefined
      : params.license == null
        ? null
        : typeof params.license === "string"
          ? params.license
          : undefined;
  const isSensitive =
    params.isSensitive === undefined
      ? undefined
      : booleanValue(params.isSensitive);
  const localOnly =
    params.localOnly === undefined ? undefined : booleanValue(params.localOnly);
  const roleIds = Array.isArray(params.roleIdsThatCanBeUsedThisEmojiAsReaction)
    ? params.roleIdsThatCanBeUsedThisEmojiAsReaction.filter(
        (id): id is string => typeof id === "string",
      )
    : undefined;
  const result = await updateCustomEmoji(c.env.DB, parsedCurrent.value, {
    name: nextName?.ok ? nextName.value : undefined,
    fileId: fileId ?? undefined,
    category,
    aliases,
    license,
    isSensitive,
    localOnly,
    roleIds,
  });
  if (!result.ok) {
    if (result.reason === "duplicate_name") {
      return misskeyError(
        c,
        "INVALID_PARAM",
        "Emoji name already exists.",
        400,
      );
    }
    return misskeyError(c, "NO_SUCH_EMOJI", "No such emoji.", 404);
  }
  const file = await findFileById(c.env.DB, result.emoji.file_id);
  return c.json(
    presentEmoji({
      ...result.emoji,
      url: file?.url ?? "",
      type: file?.type ?? "image/png",
    }),
  );
});

emojiRoutes.post("/admin/emoji/copy", async (c) => {
  const params = await readParams(c);
  const session = await requireAdmin(c, params);
  if (session instanceof Response) return session;

  const emojiId = stringValue(params, "emojiId");
  if (emojiId == null) {
    return misskeyError(c, "INVALID_PARAM", "emojiId is required.");
  }
  const emoji = await findCustomEmoji(c.env.DB, emojiId.replaceAll(":", ""));
  if (emoji == null) {
    return misskeyError(c, "NO_SUCH_EMOJI", "No such emoji.", 404);
  }
  const source = await findFileById(c.env.DB, emoji.file_id);
  if (source == null) {
    return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
  }
  const object = await getMedia(c.env, source.key);
  if (object == null) {
    return misskeyError(c, "NO_SUCH_FILE", "No such file.", 404);
  }

  const id = ulid();
  const key = mediaKey(id, source.name);
  const bytes = new Uint8Array(await object.arrayBuffer());
  await putMedia(c.env, key, bytes, source.type);
  const origin = resolveOrigin(c.env, c.req.raw);
  const file = await insertFile(c.env.DB, {
    id,
    userId: session.user.id,
    name: source.name,
    type: source.type,
    size: source.size,
    key,
    url: fileUrl(origin, id),
    isSensitive: source.is_sensitive === 1,
    caption: source.caption,
    width: source.width,
    height: source.height,
    createdAt: new Date().toISOString(),
  });
  const copied = await upsertCustomEmoji(c.env.DB, {
    name: emoji.name,
    fileId: file.id,
    category: emoji.category,
    aliases: emoji.aliases,
    license: emoji.license,
    isSensitive: emoji.is_sensitive === 1,
    localOnly: emoji.local_only === 1,
    roleIds: emoji.role_ids,
    createdAt: new Date().toISOString(),
  });
  return c.json(presentEmoji({ ...copied, url: file.url, type: file.type }));
});

export const emojiAdminV2Routes = new Hono<AppEnv>();
emojiAdminV2Routes.post("/list", async (c) => {
  const params = await readParams(c);
  const session = await requireAdmin(c, params);
  if (session instanceof Response) return session;
  const emojis = await listCustomEmojis(c.env.DB);
  return c.json({
    emojis: emojis.map(presentAdminEmoji),
    allPages: 1,
  });
});

emojiRoutes.post("/admin/emoji/delete", async (c) => {
  const params = await readParams(c);
  const session = await requireAdmin(c, params);
  if (session instanceof Response) return session;
  const parsed = validate(emojiNameSchema, params.name);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  const deleted = await deleteCustomEmoji(c.env.DB, parsed.value);
  if (!deleted) {
    return misskeyError(c, "NO_SUCH_EMOJI", "No such emoji.", 404);
  }
  return c.json({});
});

emojiRoutes.post("/admin/emoji/delete-bulk", async (c) => {
  const params = await readParams(c);
  const session = await requireAdmin(c, params);
  if (session instanceof Response) return session;
  const ids = Array.isArray(params.ids) ? params.ids : [];
  for (const id of ids) {
    if (typeof id !== "string") continue;
    await deleteCustomEmoji(c.env.DB, id.replaceAll(":", ""));
  }
  return c.json({});
});
