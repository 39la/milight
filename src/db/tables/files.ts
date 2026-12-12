import { desc, eq, inArray } from "drizzle-orm";

import { batchRows, chunk, orm, type Database } from "../client.ts";
import { files, note_files, post_attachments } from "../schema.ts";

export type FileRecord = typeof files.$inferSelect;

type FileInsert = typeof files.$inferInsert;

export type NewFile = Omit<
  FileInsert,
  "user_id" | "is_sensitive" | "created_at"
> & {
  userId: string;
  isSensitive: boolean;
  createdAt: string;
};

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
  await orm(db).insert(files).values(row);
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

/** Post ids that have at least one local or remote attachment. */
export async function listPostIdsWithFiles(
  db: D1Database,
  postIds: string[],
): Promise<Set<string>> {
  if (postIds.length === 0) return new Set();
  const client = orm(db);
  const [local, remote] = await client.batch([
    client
      .select({ postId: note_files.post_id })
      .from(note_files)
      .where(inArray(note_files.post_id, postIds)),
    client
      .select({ postId: post_attachments.post_id })
      .from(post_attachments)
      .where(inArray(post_attachments.post_id, postIds)),
  ]);
  return new Set(
    [
      ...(local as { postId: string }[]),
      ...(remote as { postId: string }[]),
    ].map((row) => row.postId),
  );
}

export async function findFilesByIds(
  db: D1Database,
  ids: string[],
): Promise<FileRecord[]> {
  if (ids.length === 0) return [];
  const client = orm(db);
  const rows = await batchRows<FileRecord>(
    db,
    chunk(ids).map((part) =>
      client.select().from(files).where(inArray(files.id, part)),
    ),
  );
  return rows.flat();
}

/** Files attached to each post, in attachment order. */
export interface PostFileRow {
  postId: string;
  file: FileRecord;
}

/** Query builder for attached files; use it inside `batch()`. */
export function selectPostFiles(client: Database, postIds: string[]) {
  return client
    .select({ postId: note_files.post_id, file: files })
    .from(note_files)
    .innerJoin(files, eq(note_files.file_id, files.id))
    .where(inArray(note_files.post_id, postIds))
    .orderBy(note_files.post_id, note_files.position);
}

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
