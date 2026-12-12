import { batch, orm } from "../client.ts";
import { note_files, post_mentions, post_tags, posts } from "../schema.ts";
import type { NewPost, PostRecord } from "../tables/posts.ts";

/**
 * Inserts a post together with its hashtags and attached files.
 *
 * New-note creation used to do three separate D1 writes. The post insert uses
 * RETURNING, while tags and files are independent, so all three go in one
 * `batch()`.
 */
export async function insertPostWithRelations(
  db: D1Database,
  post: NewPost,
  tags: string[],
  fileIds: string[],
  mentionActorUris: string[] = [],
): Promise<PostRecord> {
  const client = orm(db);
  const statements = [
    client
      .insert(posts)
      .values(post)
      .onConflictDoUpdate({
        target: posts.uri,
        set: {
          content_html: post.content_html,
          summary: post.summary,
          sensitive: post.sensitive,
          updated_at: post.updated_at,
        },
      })
      .returning(),
    ...(tags.length === 0
      ? []
      : [
          client
            .insert(post_tags)
            .values(tags.map((tag) => ({ post_id: post.id, tag })))
            .onConflictDoNothing({
              target: [post_tags.post_id, post_tags.tag],
            }),
        ]),
    ...(fileIds.length === 0
      ? []
      : [
          client
            .insert(note_files)
            .values(
              fileIds.map((fileId, position) => ({
                post_id: post.id,
                file_id: fileId,
                position,
              })),
            )
            .onConflictDoNothing(),
        ]),
    ...(mentionActorUris.length === 0
      ? []
      : [
          client
            .insert(post_mentions)
            .values(
              [...new Set(mentionActorUris)].map((actorUri) => ({
                post_id: post.id,
                actor_uri: actorUri,
              })),
            )
            .onConflictDoNothing(),
        ]),
  ];
  const results = (await batch(
    db,
    statements as [
      (typeof statements)[number],
      ...(typeof statements)[number][],
    ],
  )) as [PostRecord[], ...unknown[]];
  const stored = results[0][0];
  if (stored == null) {
    throw new Error(`failed to store post ${post.uri}`);
  }
  return stored;
}
