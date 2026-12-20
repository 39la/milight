// SPDX-License-Identifier: AGPL-3.0-or-later

import type { NotificationType as StorageNotificationType } from "../../db/tables/notifications.ts";

/**
 * Mapping between milight's storage vocabulary and Mastodon notification
 * types.
 *
 * Mastodon has no notification type for a reaction (Misskey clients show
 * reactions; this facade surfaces them as favourites) and no type for a
 * follow request being accepted. Replies and quotes are mentions on Mastodon.
 */
export type MastodonNotificationType =
  | "follow"
  | "favourite"
  | "reblog"
  | "mention"
  | "follow_request";

export function mastodonNotificationType(
  type: string,
): MastodonNotificationType | null {
  switch (type) {
    case "follow":
      return "follow";
    case "favourite":
    case "reaction":
      return "favourite";
    case "reblog":
      return "reblog";
    case "mention":
    case "reply":
    case "quote":
      return "mention";
    case "receiveFollowRequest":
      return "follow_request";
    case "followRequestAccepted":
      // Mastodon has no equivalent of a follow request being accepted.
      return null;
    default:
      return null;
  }
}

/** Storage notification types that have no Mastodon representation. */
export const MASTODON_HIDDEN_NOTIFICATION_TYPES: readonly StorageNotificationType[] =
  ["followRequestAccepted"];

const FILTER_MAP: Record<string, readonly StorageNotificationType[]> = {
  follow: ["follow"],
  favourite: ["favourite", "reaction"],
  reaction: ["reaction", "favourite"],
  reblog: ["reblog"],
  mention: ["mention", "reply", "quote"],
  follow_request: ["receiveFollowRequest"],
};

/** Translates Mastodon `types[]` filters to storage notification types. */
export function storageNotificationTypesForMastodonFilter(
  types: readonly string[],
): StorageNotificationType[] {
  const out = new Set<StorageNotificationType>();
  for (const type of types) {
    for (const storage of FILTER_MAP[type] ?? []) out.add(storage);
  }
  return [...out];
}
