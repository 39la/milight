import {
  EMPTY_ACCOUNT_COUNTS,
  type AccountCounts,
} from "../../domain/accounts.ts";
import type {
  AccountView,
  NotificationView,
  PostView,
} from "../../domain/views.ts";
import { mastodonNotificationType } from "./notifications.ts";
import {
  serializeAccount,
  serializeAnnounceStatus,
  serializeStatus,
  type MastodonAccount,
} from "./serializers.ts";

/**
 * Mastodon response shapes. Pure mapping: the caller loads `PostView` /
 * `AccountView` (see `domain/views.ts`) and passes the origin for URLs.
 */

export type AnnounceView = {
  id: string;
  created_at: string;
  actor_id: string;
  post_id: string;
};

export function presentAccount(
  view: AccountView,
  origin: string,
): MastodonAccount {
  return serializeAccount(view.actor, origin, view.counts, view.emojis ?? {});
}

export function presentStatus(
  view: PostView,
  origin: string,
  authorCounts: AccountCounts = EMPTY_ACCOUNT_COUNTS,
): Record<string, unknown> {
  return serializeStatus(
    view.post,
    serializeAccount(view.actor, origin, authorCounts),
    {
      counts: view.counts,
      viewer: view.viewer,
      replyToActorId: view.replyToActorId,
      tags: view.tags.map((tag) => ({
        name: tag,
        url: `${origin}/tags/${encodeURIComponent(tag)}`,
      })),
      files: view.files,
      emojis: view.emojis,
    },
  );
}

export function presentStatuses(
  views: PostView[],
  origin: string,
): Record<string, unknown>[] {
  return views.map((view) => presentStatus(view, origin));
}

/**
 * Mastodon represents a boost as a status whose `reblog` is the original. The
 * caller supplies both views plus the viewer's boost flag.
 */
export function presentAnnounce(
  announce: AnnounceView,
  booster: AccountView,
  original: PostView,
  origin: string,
  reblogged: boolean,
): Record<string, unknown> {
  return serializeAnnounceStatus(
    announce,
    presentAccount(booster, origin),
    presentStatus(original, origin),
    { favourited: false, reblogged, bookmarked: false },
  );
}

/** Mastodon has no reaction notification; surface it as a favourite. */
export function presentNotification(
  view: NotificationView,
  origin: string,
): Record<string, unknown> | null {
  const type = mastodonNotificationType(view.notification.type);
  if (type == null) return null;
  return {
    id: view.notification.id,
    type,
    created_at: view.notification.created_at,
    account: serializeAccount(view.actor, origin, EMPTY_ACCOUNT_COUNTS),
    status: view.post == null ? null : presentStatus(view.post, origin),
  };
}

export function presentNotifications(
  views: NotificationView[],
  origin: string,
): Record<string, unknown>[] {
  return views.flatMap((view) => {
    const notification = presentNotification(view, origin);
    return notification == null ? [] : [notification];
  });
}
