// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Custom emoji reaction parsing. Misskey uses `:name:` for local emoji,
 * `:name@host:` for a remote instance's emoji, and `@.` as the explicit local
 * host marker. Keeping the canonical host form is what lets clients resolve
 * `reactionEmojis[name@host]`.
 */
export interface ParsedCustomEmojiReaction {
  name: string;
  host: string | null;
  /** Key clients look up in `reactionEmojis`. */
  key: string;
}

const CUSTOM_EMOJI_REACTION = /^:([A-Za-z0-9_+-]+)(?:@([A-Za-z0-9.-]+))?:$/;

export function parseCustomEmojiReaction(
  reaction: string,
): ParsedCustomEmojiReaction | null {
  const match = CUSTOM_EMOJI_REACTION.exec(reaction);
  if (match == null) return null;
  const name = match[1]!;
  const rawHost = match[2];
  if (rawHost == null || rawHost === ".") {
    return { name, host: null, key: name };
  }
  const host = rawHost.toLowerCase();
  return { name, host, key: `${name}@${host}` };
}

/**
 * Canonicalizes an inbound custom emoji reaction to the reacting actor's
 * origin, matching Misskey's `ReactionService.create` behavior. Unicode and
 * unknown reaction strings are returned unchanged.
 */
export function canonicalInboundReaction(
  reaction: string,
  actorDomain: string | null,
): string {
  const parsed = parseCustomEmojiReaction(reaction);
  if (parsed == null) return reaction;
  if (actorDomain == null || actorDomain === "") {
    return parsed.host == null
      ? `:${parsed.name}:`
      : `:${parsed.name}@${parsed.host}:`;
  }
  return `:${parsed.name}@${actorDomain.toLowerCase()}:`;
}
