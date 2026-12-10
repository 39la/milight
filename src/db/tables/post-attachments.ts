// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, inArray } from "drizzle-orm";

import { orm } from "../client.ts";
import { post_attachments } from "../schema.ts";

export type PostAttachmentRecord = typeof post_attachments.$inferSelect;

export interface RemoteAttachmentInput {
  url: string;
  mediaType: string;
  name: string;
  width: number | null;
  height: number | null;
  blurhash?: string | null;
  isSensitive: boolean;
}

/** Replaces all remote attachments for a post (used by Create and Update). */
export async function replacePostAttachments(
  db: D1Database,
  postId: string,
  attachments: readonly RemoteAttachmentInput[],
): Promise<void> {
  await orm(db)
    .delete(post_attachments)
    .where(eq(post_attachments.post_id, postId));
  if (attachments.length === 0) return;
  await orm(db)
    .insert(post_attachments)
    .values(
      attachments.map((attachment, position) => ({
        post_id: postId,
        position,
        url: attachment.url,
        media_type: attachment.mediaType,
        name: attachment.name,
        width: attachment.width,
        height: attachment.height,
        blurhash: attachment.blurhash ?? null,
        is_sensitive: attachment.isSensitive ? 1 : 0,
      })),
    );
}

export async function listPostAttachments(
  db: D1Database,
  postIds: string[],
): Promise<Map<string, PostAttachmentRecord[]>> {
  if (postIds.length === 0) return new Map();
  const rows = await orm(db)
    .select()
    .from(post_attachments)
    .where(inArray(post_attachments.post_id, postIds))
    .orderBy(post_attachments.post_id, post_attachments.position);

  const byPost = new Map<string, PostAttachmentRecord[]>();
  for (const row of rows) {
    const list = byPost.get(row.post_id) ?? [];
    list.push(row);
    byPost.set(row.post_id, list);
  }
  return byPost;
}

export async function deletePostAttachments(
  db: D1Database,
  postId: string,
): Promise<void> {
  await orm(db)
    .delete(post_attachments)
    .where(and(eq(post_attachments.post_id, postId)));
}
