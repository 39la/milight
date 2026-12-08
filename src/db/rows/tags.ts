import type { PostTagRow } from "../tables/tags.ts";

/** Groups tag rows by post id. Shared by single and batched loaders. */
export function groupPostTags(rows: PostTagRow[]): Map<string, string[]> {
  const byPost = new Map<string, string[]>();
  for (const row of rows) {
    const list = byPost.get(row.post_id) ?? [];
    list.push(row.tag);
    byPost.set(row.post_id, list);
  }
  return byPost;
}
