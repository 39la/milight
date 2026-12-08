import { desc, eq, inArray } from "drizzle-orm";

import { orm } from "./client.ts";
import { files } from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

export type FileRecord = typeof files.$inferSelect;

export interface NewFile {
  id: string;
  userId: string;
  name: string;
  type: string;
  size: number;
  key: string;
  url: string;
  isSensitive: boolean;
  caption?: string | null;
  width?: number | null;
  height?: number | null;
  createdAt: string;
}

export async function insertFile(
  db: D1Database,
  input: NewFile,
): Promise<FileRecord> {
  const row: typeof files.$inferInsert = {
    id: input.id,
    user_id: input.userId,
    name: input.name,
    type: input.type,
    size: input.size,
    key: input.key,
    url: input.url,
    is_sensitive: input.isSensitive ? 1 : 0,
    caption: input.caption ?? null,
    width: input.width ?? null,
    height: input.height ?? null,
    created_at: input.createdAt,
  };
  await orm(db).insert(files).values(parseRow(insertSchemas.file, row));
  const stored = await findFileById(db, input.id);
  if (stored == null) throw new Error(`failed to store file ${input.id}`);
  return stored;
}

export async function findFileById(
  db: D1Database,
  id: string,
): Promise<FileRecord | null> {
  return (
    (await orm(db).select().from(files).where(eq(files.id, id)).get()) ?? null
  );
}

export async function findFilesByIds(
  db: D1Database,
  ids: string[],
): Promise<FileRecord[]> {
  if (ids.length === 0) return [];
  return await orm(db).select().from(files).where(inArray(files.id, ids));
}

/** Files attached to each post, in attachment order. */
export async function deleteFileById(
  db: D1Database,
  id: string,
): Promise<FileRecord | null> {
  const existing = await findFileById(db, id);
  if (existing == null) return null;
  await orm(db).delete(files).where(eq(files.id, id));
  return existing;
}

/** Most recent uploads for a user, used by the drive file picker. */
export async function listFilesByUser(
  db: D1Database,
  userId: string,
  limit = 20,
): Promise<FileRecord[]> {
  return await orm(db)
    .select()
    .from(files)
    .where(eq(files.user_id, userId))
    .orderBy(desc(files.created_at))
    .limit(limit);
}
