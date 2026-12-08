import { asc, eq } from "drizzle-orm";

import { orm } from "./client.ts";
import { custom_emojis, files } from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

export interface EmojiRecord {
  name: string;
  file_id: string;
  category: string | null;
  aliases: string[];
  license: string | null;
  is_sensitive: number;
  local_only: number;
  role_ids: string[];
  created_at: string;
}

export interface EmojiWithUrl extends EmojiRecord {
  url: string;
  type: string;
}

function toRecord(row: typeof custom_emojis.$inferSelect): EmojiRecord {
  return {
    name: row.name,
    file_id: row.file_id,
    category: row.category,
    aliases: row.aliases,
    license: row.license,
    is_sensitive: row.is_sensitive,
    local_only: row.local_only,
    role_ids: row.role_ids,
    created_at: row.created_at,
  };
}

export async function listCustomEmojis(
  db: D1Database,
): Promise<EmojiWithUrl[]> {
  const rows = await orm(db)
    .select({ emoji: custom_emojis, file: files })
    .from(custom_emojis)
    .innerJoin(files, eq(custom_emojis.file_id, files.id))
    .orderBy(asc(custom_emojis.name));
  return rows.map((row) => ({
    ...toRecord(row.emoji),
    url: row.file.url,
    type: row.file.type,
  }));
}

export async function findCustomEmoji(
  db: D1Database,
  name: string,
): Promise<EmojiWithUrl | null> {
  const row = await orm(db)
    .select({ emoji: custom_emojis, file: files })
    .from(custom_emojis)
    .innerJoin(files, eq(custom_emojis.file_id, files.id))
    .where(eq(custom_emojis.name, name))
    .get();
  if (row == null) return null;
  return { ...toRecord(row.emoji), url: row.file.url, type: row.file.type };
}

export async function upsertCustomEmoji(
  db: D1Database,
  input: {
    name: string;
    fileId: string;
    category?: string | null;
    aliases: string[];
    license?: string | null;
    isSensitive?: boolean;
    localOnly?: boolean;
    roleIds?: string[];
    createdAt: string;
  },
): Promise<EmojiRecord> {
  const values = {
    name: input.name,
    file_id: input.fileId,
    category: input.category ?? null,
    aliases: input.aliases,
    license: input.license ?? null,
    is_sensitive: input.isSensitive ? 1 : 0,
    local_only: input.localOnly ? 1 : 0,
    role_ids: input.roleIds ?? [],
    created_at: input.createdAt,
  };
  await orm(db)
    .insert(custom_emojis)
    .values(parseRow(insertSchemas.customEmoji, values))
    .onConflictDoUpdate({
      target: custom_emojis.name,
      set: {
        file_id: values.file_id,
        category: values.category,
        aliases: values.aliases,
        license: values.license,
        is_sensitive: values.is_sensitive,
        local_only: values.local_only,
        role_ids: values.role_ids,
      },
    });
  const stored = await findCustomEmoji(db, input.name);
  if (stored == null) throw new Error("failed to store emoji");
  return stored;
}

export async function deleteCustomEmoji(
  db: D1Database,
  name: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(custom_emojis)
    .where(eq(custom_emojis.name, name))
    .returning({ name: custom_emojis.name });
  return deleted.length > 0;
}

export type UpdateEmojiResult =
  | { ok: true; emoji: EmojiRecord }
  | { ok: false; reason: "no_such_emoji" | "duplicate_name" };

/** Updates an emoji, including renaming its primary key. */
export async function updateCustomEmoji(
  db: D1Database,
  currentName: string,
  values: {
    name?: string;
    fileId?: string;
    category?: string | null;
    aliases?: string[];
    license?: string | null;
    isSensitive?: boolean;
    localOnly?: boolean;
    roleIds?: string[];
  },
): Promise<UpdateEmojiResult> {
  const existing = await findCustomEmoji(db, currentName);
  if (existing == null) return { ok: false, reason: "no_such_emoji" };

  const nextName = values.name ?? currentName;
  if (nextName !== currentName) {
    const duplicate = await findCustomEmoji(db, nextName);
    if (duplicate != null) return { ok: false, reason: "duplicate_name" };
  }

  const set: Record<string, unknown> = { name: nextName };
  if (values.fileId !== undefined) set.file_id = values.fileId;
  if (values.category !== undefined) set.category = values.category;
  if (values.aliases !== undefined) set.aliases = values.aliases;
  if (values.license !== undefined) set.license = values.license;
  if (values.isSensitive !== undefined) {
    set.is_sensitive = values.isSensitive ? 1 : 0;
  }
  if (values.localOnly !== undefined) {
    set.local_only = values.localOnly ? 1 : 0;
  }
  if (values.roleIds !== undefined) set.role_ids = values.roleIds;
  await orm(db)
    .update(custom_emojis)
    .set(set)
    .where(eq(custom_emojis.name, currentName));

  const updated = await findCustomEmoji(db, nextName);
  if (updated == null) throw new Error("failed to update emoji");
  return { ok: true, emoji: updated };
}
