import type { FileRecord, PostFileRow } from "../tables/files.ts";

/** Groups attached files by post id, preserving position order. */
export function groupPostFiles(rows: PostFileRow[]): Map<string, FileRecord[]> {
  const byPost = new Map<string, FileRecord[]>();
  for (const row of rows) {
    const list = byPost.get(row.postId) ?? [];
    list.push(row.file);
    byPost.set(row.postId, list);
  }
  return byPost;
}
