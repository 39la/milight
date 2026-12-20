// SPDX-License-Identifier: AGPL-3.0-or-later

import { and, eq, inArray, sql } from "drizzle-orm";

import { orm } from "../client.ts";
import { remote_emojis } from "../schema.ts";

export type RemoteEmojiRecord = typeof remote_emojis.$inferSelect;

export interface RemoteEmojiInput {
  /** Shortcode without the surrounding colons. */
  name: string;
  url: string;
}

/** Upserts the custom emoji advertised by a remote actor / note. */
export async function upsertRemoteEmojis(
  db: D1Database,
  domain: string,
  emojis: readonly RemoteEmojiInput[],
  now: string,
): Promise<void> {
  if (emojis.length === 0) return;
  await orm(db)
    .insert(remote_emojis)
    .values(
      emojis.map((emoji) => ({
        domain,
        name: emoji.name,
        url: emoji.url,
        updated_at: now,
      })),
    )
    .onConflictDoUpdate({
      target: [remote_emojis.domain, remote_emojis.name],
      set: { url: sql`excluded.url`, updated_at: now },
    });
}

/** Emoji URL map for each requested domain: domain → shortcode → URL. */
export async function listRemoteEmojiUrls(
  db: D1Database,
  domains: string[],
): Promise<Map<string, Map<string, string>>> {
  if (domains.length === 0) return new Map();
  const rows = await orm(db)
    .select()
    .from(remote_emojis)
    .where(inArray(remote_emojis.domain, domains));

  const byDomain = new Map<string, Map<string, string>>();
  for (const row of rows) {
    const map = byDomain.get(row.domain) ?? new Map<string, string>();
    map.set(row.name, row.url);
    byDomain.set(row.domain, map);
  }
  return byDomain;
}

/** Resolves one cached remote emoji URL by origin domain and shortcode. */
export async function findRemoteEmojiUrl(
  db: D1Database,
  domain: string,
  name: string,
): Promise<string | null> {
  const row = await orm(db)
    .select({ url: remote_emojis.url })
    .from(remote_emojis)
    .where(
      and(
        eq(remote_emojis.domain, domain.toLowerCase()),
        eq(remote_emojis.name, name),
      ),
    )
    .get();
  return row?.url ?? null;
}
