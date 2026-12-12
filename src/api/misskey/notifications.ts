import type { NotificationType } from "../../db/tables/notifications.ts";

/**
 * Maps Misskey client notification type names onto this server's storage
 * vocabulary. A favourite is a `reaction` to the client, and a reblog is a
 * `renote`.
 */
export function notificationTypesForClient(
  names: readonly string[],
): NotificationType[] {
  const out = new Set<NotificationType>();
  for (const name of names) {
    switch (name) {
      case "reaction":
      case "favourite":
        out.add("reaction");
        out.add("favourite");
        break;
      case "renote":
        out.add("reblog");
        break;
      case "follow":
      case "mention":
      case "reply":
      case "quote":
      case "receiveFollowRequest":
      case "followRequestAccepted":
        out.add(name);
        break;
      default:
        // reply/quote and future types have no local rows yet.
        break;
    }
  }
  return [...out];
}
