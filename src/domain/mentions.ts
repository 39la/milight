// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * `@username` / `@username@host` extraction shared by local notifications and
 * inbound federation. Text is expected to be plain text, not HTML.
 */

const MENTION_PATTERN =
  /(?<![A-Za-z0-9_@])@([A-Za-z0-9_]+)(?:@([A-Za-z0-9.-]+))?/g;

export interface ParsedMention {
  username: string;
  host: string | null;
}

export function parseMentions(text: string): ParsedMention[] {
  const mentions: ParsedMention[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(MENTION_PATTERN)) {
    const username = match[1]?.toLowerCase();
    if (username == null) continue;
    const host = match[2]?.toLowerCase() ?? null;
    const key = `${username}@${host ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    mentions.push({ username, host });
  }

  return mentions;
}

/** Whether the mention targets the instance itself (bare or explicit host). */
export function isLocalMention(
  mention: ParsedMention,
  localHost: string,
): boolean {
  return mention.host == null || mention.host === localHost.toLowerCase();
}
