// SPDX-License-Identifier: AGPL-3.0-or-later

import { orm } from "../db/client.ts";
import { selectPostFiles } from "../db/tables/files.ts";

/**
 * ActivityPub `attachment` descriptors for a local post's files.
 *
 * The URL is made absolute against the instance origin so remotes can fetch
 * it without knowing the deployment host.
 */
export interface NoteAttachment {
  url: string;
  mediaType: string;
  /** ActivityPub `Image.name` is alt text, not the upload filename. */
  name: string | null;
  width: number | null;
  height: number | null;
  isSensitive: boolean;
}

export async function buildNoteAttachments(
  db: D1Database,
  postId: string,
  origin: string,
): Promise<NoteAttachment[]> {
  const rows = await selectPostFiles(orm(db), [postId]);
  return rows.map(({ file }) => ({
    url: new URL(file.url, origin).href,
    mediaType: file.type,
    name: file.caption,
    width: file.width,
    height: file.height,
    isSensitive: file.is_sensitive === 1,
  }));
}
