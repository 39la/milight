import {
  EMPTY_MISSKEY_COUNTS,
  type MisskeyCounts,
} from "../../domain/accounts.ts";
import type { FileRecord } from "../../db/tables/files.ts";
import type { AttachmentView } from "../../domain/views.ts";
import type { AchievementRecord } from "../../db/tables/achievements.ts";
import type { CredentialRecord } from "../../db/tables/passkeys.ts";
import type { UserRecord } from "../../db/tables/users.ts";
import type { NotificationView, PostView } from "../../domain/views.ts";
import { MISSKEY_POLICIES } from "./policies.ts";
import {
  serializeNote,
  serializeUser,
  type MisskeyDriveFile,
  type MisskeyMe,
  type MisskeyNote,
  type MisskeyNotification,
  type MisskeyUser,
} from "./serializers.ts";

/**
 * Misskey response shapes. Pure mapping over `domain/views.ts` read models.
 */

/** `DriveFile` as embedded in notes and returned by `drive/files/*`. */
export function presentDriveFile(file: FileRecord): MisskeyDriveFile {
  return {
    id: file.id,
    createdAt: file.created_at,
    name: file.name,
    type: file.type,
    md5: "",
    size: file.size,
    isSensitive: file.is_sensitive === 1,
    blurhash: null,
    properties:
      file.width == null || file.height == null
        ? {}
        : { width: file.width, height: file.height },
    url: file.url,
    thumbnailUrl: file.url,
    comment: file.caption,
    folderId: null,
    userId: file.user_id,
  };
}

export function presentUser(
  view: {
    actor: import("../../db/tables/actors.ts").ActorRecord;
    counts: MisskeyCounts;
    profile?: import("../../db/tables/users.ts").UserRecord | null;
  },
  emojis: Record<string, string> = {},
): MisskeyUser {
  return serializeUser(view.actor, view.counts, view.profile, emojis);
}

export function presentUserWithoutCounts(
  view: {
    actor: import("../../db/tables/actors.ts").ActorRecord;
    profile?: import("../../db/tables/users.ts").UserRecord | null;
  },
  emojis: Record<string, string> = {},
): MisskeyUser {
  return serializeUser(view.actor, EMPTY_MISSKEY_COUNTS, view.profile, emojis);
}

/** Attachment embedded in a Note. Remote files have no local R2 object. */
export function presentAttachment(file: AttachmentView): MisskeyDriveFile {
  return {
    id: file.id,
    createdAt: file.createdAt,
    name: file.name,
    type: file.type,
    md5: "",
    size: file.size,
    isSensitive: file.isSensitive,
    blurhash: null,
    properties:
      file.width == null || file.height == null
        ? {}
        : { width: file.width, height: file.height },
    url: file.url,
    thumbnailUrl: file.url,
    comment: file.comment,
    folderId: null,
    userId: file.userId ?? "",
  };
}

export function presentNote(view: PostView): MisskeyNote {
  return serializeNote(
    view.post,
    presentUserWithoutCounts({ actor: view.actor }, view.actorEmojis),
    {
      reactionCount: view.reactions.count,
      reactions: view.reactions.byEmoji,
      myReaction: view.reactions.myReaction,
      renoteCount: view.counts.reblogs,
      repliesCount: view.counts.replies,
      files: view.files.map(presentAttachment),
      emojis: view.emojis,
      reactionEmojis: view.reactionEmojis,
      poll: view.poll,
      renote:
        view.renote == null
          ? null
          : serializeNote(
              view.renote.post,
              presentUserWithoutCounts({ actor: view.renote.actor }),
            ),
    },
  );
}

export function presentNotes(views: PostView[]): MisskeyNote[] {
  return views.map((view) => presentNote(view));
}

export function presentNotification(
  view: NotificationView,
): MisskeyNotification | null {
  const notification = view.notification;
  const base = {
    id: notification.id,
    createdAt: notification.created_at,
    userId: view.actor.id,
    user: presentUserWithoutCounts({ actor: view.actor }),
    isRead: notification.read_at != null,
  };

  switch (notification.type) {
    case "favourite":
    case "reaction": {
      if (view.post == null) return null;
      return {
        ...base,
        type: "reaction",
        note: presentNote(view.post),
        reaction: notification.reaction ?? "⭐",
      };
    }
    case "reblog":
      if (view.post == null) return null;
      return { ...base, type: "renote", note: presentNote(view.post) };
    case "mention":
      if (view.post == null) return null;
      return { ...base, type: "mention", note: presentNote(view.post) };
    case "reply":
      if (view.post == null) return null;
      return { ...base, type: "reply", note: presentNote(view.post) };
    case "quote":
      if (view.post == null) return null;
      return { ...base, type: "quote", note: presentNote(view.post) };
    case "follow":
      return { ...base, type: "follow" };
    case "receiveFollowRequest":
      return { ...base, type: "receiveFollowRequest" };
    case "followRequestAccepted":
      return { ...base, type: "followRequestAccepted", message: null };
    default:
      return null;
  }
}

export function presentNotifications(
  views: NotificationView[],
): MisskeyNotification[] {
  return views.flatMap((view) => {
    const notification = presentNotification(view);
    return notification == null ? [] : [notification];
  });
}

/**
 * Collapses consecutive reactions/favourites on the same note and consecutive
 * renotes of the same note, matching Misskey's `i/notifications-grouped`.
 *
 * Follows and favourites without a note stay individual, as they do upstream.
 * The internal `noteId` used for matching is stripped before returning.
 */
export function presentGroupedNotifications(
  views: NotificationView[],
): MisskeyNotification[] {
  type Grouped = MisskeyNotification & { noteId?: string | null };
  const out: Grouped[] = [];
  const userLite = (actor: import("../../db/tables/actors.ts").ActorRecord) =>
    presentUserWithoutCounts({ actor });

  for (const view of views) {
    const notification = view.notification;
    const postId = view.post?.post.id ?? null;

    if (
      postId != null &&
      (notification.type === "reaction" || notification.type === "favourite")
    ) {
      const last = out.at(-1);
      if (last?.type === "reaction:grouped" && last.noteId === postId) {
        last.reactions.push({
          user: userLite(view.actor),
          reaction: notification.reaction ?? "⭐",
        });
        last.id = notification.id;
        continue;
      }
      out.push({
        id: notification.id,
        createdAt: notification.created_at,
        type: "reaction:grouped",
        note: presentNote(view.post!),
        reactions: [
          {
            user: userLite(view.actor),
            reaction: notification.reaction ?? "⭐",
          },
        ],
        isRead: notification.read_at != null,
        noteId: postId,
      });
      continue;
    }

    if (postId != null && notification.type === "reblog") {
      const last = out.at(-1);
      if (last?.type === "renote:grouped" && last.noteId === postId) {
        last.users.push(userLite(view.actor));
        last.id = notification.id;
        continue;
      }
      out.push({
        id: notification.id,
        createdAt: notification.created_at,
        type: "renote:grouped",
        note: presentNote(view.post!),
        users: [userLite(view.actor)],
        isRead: notification.read_at != null,
        noteId: postId,
      });
      continue;
    }

    const single = presentNotification(view);
    if (single != null) out.push(single);
  }

  return out.map(({ noteId: _noteId, ...rest }) => rest);
}

/** Keeps only names the pinned `misskey-js` release knows about. */
export function presentAchievements(
  achievements: AchievementRecord[],
): MisskeyMe["achievements"] {
  return achievements.map((achievement) => ({
    name: achievement.name,
    unlockedAt: Date.parse(achievement.unlocked_at),
  }));
}

/** `/api/i` payload: `MeDetailed` plus the values milight tracks locally. */
export function presentMe(
  user: MisskeyUser,
  isAdmin: boolean,
  achievements: AchievementRecord[] = [],
  memo: string | null = null,
  profile: UserRecord | null = null,
  credentials: CredentialRecord[] = [],
  loggedInDays = 0,
  unread: {
    unreadNotificationsCount: number;
    hasPendingReceivedFollowRequest: boolean;
  } = { unreadNotificationsCount: 0, hasPendingReceivedFollowRequest: false },
): MisskeyMe {
  return {
    ...user,
    avatarId: profile?.avatar_file_id ?? null,
    bannerId: profile?.banner_file_id ?? null,
    email: null,
    emailVerified: false,
    followedMessage: profile?.followed_message ?? null,
    isAdmin,
    isModerator: false,
    isSuspended: false,
    isSilenced: false,
    isLocked: user.isLocked,
    isBot: user.isBot,
    isCat: user.isCat,
    isDeleted: false,
    memo,
    injectFeaturedNote: false,
    receiveAnnouncementEmail: false,
    alwaysMarkNsfw: false,
    autoSensitive: false,
    carefulBot: false,
    autoAcceptFollowed: false,
    followApprovalLocalSeconds: null,
    followApprovalRemoteSeconds: null,
    noCrawle: profile?.no_crawle === 1,
    preventAiLearning: profile?.prevent_ai_learning === 1,
    isExplorable: profile == null ? true : profile.is_explorable === 1,
    hideOnlineStatus: profile?.hide_online_status === 1,
    twoFactorBackupCodesStock: "none",
    twoFactorEnabled: false,
    usePasswordLessLogin: false,
    securityKeys: credentials.length > 0,
    securityKeysList: credentials.map((credential) => ({
      id: credential.id,
      name: credential.name ?? "Passkey",
      lastUsed: credential.last_used_at ?? credential.created_at,
    })),
    policies: {
      ...MISSKEY_POLICIES,
      uploadableFileTypes: [...MISSKEY_POLICIES.uploadableFileTypes],
    },
    // Defaults for the MeDetailed-only fields the official client reads
    // without optional chaining. Announcements and mutes are not implemented
    // yet, so empty values are accurate for now.
    notificationRecieveConfig: profile?.notification_recieve_config ?? {},
    emailNotificationTypes: [],
    loggedInDays,
    hasUnreadAnnouncement: false,
    unreadAnnouncements: [],
    hasUnreadAntenna: false,
    hasUnreadChannel: false,
    hasUnreadChatMessages: false,
    hasUnreadMentions: false,
    hasUnreadNotification: unread.unreadNotificationsCount > 0,
    hasUnreadSpecifiedNotes: false,
    hasPendingReceivedFollowRequest: unread.hasPendingReceivedFollowRequest,
    unreadNotificationsCount: unread.unreadNotificationsCount,
    mutedWords: [],
    hardMutedWords: [],
    mutedInstances: [],
    achievements: presentAchievements(achievements),
  };
}

/** `/api/users/relation`. */
export function presentRelation(view: {
  id?: string;
  following: boolean;
  followedBy: boolean;
  requested?: boolean;
  requestedBy?: boolean;
  blocking: boolean;
  blockedBy?: boolean;
  muting: boolean;
}): Record<string, unknown> {
  return {
    ...(view.id == null ? {} : { id: view.id }),
    isFollowing: view.following,
    hasPendingFollowRequestFromYou: view.requested === true,
    hasPendingFollowRequestToYou: view.requestedBy === true,
    isFollowed: view.followedBy,
    isBlocking: view.blocking,
    isBlocked: view.blockedBy === true,
    isMuted: view.muting,
    isRenoteMuted: false,
  };
}

/** `/api/hashtags/trend` entry. The client draws a sparkline over `chart`. */
export function presentHashtagTrend(
  entries: Array<{
    tag: string;
    count: number;
    usersCount: number;
    chart: number[];
  }>,
): Record<string, unknown>[] {
  return entries.map((entry) => ({
    tag: entry.tag,
    chart: entry.chart,
    usersCount: entry.usersCount,
    noteCount: entry.count,
  }));
}

export function presentHashtag(
  tag: string,
  count: number,
  usersCount: number,
): Record<string, unknown> {
  return {
    tag: tag.toLowerCase(),
    mentionedUsersCount: usersCount,
    mentionedLocalUsersCount: usersCount,
    mentionedRemoteUsersCount: 0,
    attachedUsersCount: usersCount,
    attachedLocalUsersCount: usersCount,
    attachedRemoteUsersCount: 0,
    noteCount: count,
  };
}

/** A renote as Misskey represents it: a Note with `renoteId` + `renote`. */
export function presentRenoteNote(
  announce: {
    id: string;
    created_at: string;
    actor_id: string;
    uri: string;
    local_only?: number;
  },
  original: MisskeyNote,
  actor: import("../../db/tables/actors.ts").ActorRecord,
): MisskeyNote {
  return {
    id: announce.id,
    createdAt: announce.created_at,
    userId: announce.actor_id,
    user: presentUserWithoutCounts({ actor }),
    text: null,
    cw: null,
    visibility: original.visibility,
    localOnly: announce.local_only === 1,
    renoteCount: 0,
    repliesCount: 0,
    reactionCount: 0,
    reactions: {},
    reactionAcceptance: null,
    myReaction: null,
    reactionEmojis: {},
    emojis: {},
    fileIds: [],
    files: [],
    replyId: null,
    renoteId: original.id,
    renote: original,
    ...(actor.domain == null ? {} : { uri: announce.uri, url: announce.uri }),
  };
}

/** `ap/get` and `ap/show` envelope. */
export function presentApObject(
  type: "Note" | "User",
  object: unknown,
): Record<string, unknown> {
  return { type, object };
}

/** `/api/drive` usage summary. */
export function presentDriveInfo(
  usage: number,
  filesCount: number,
): Record<string, unknown> {
  return { capacity: 100 * 1024 * 1024, usage, filesCount };
}

/** `notes/reactions` entry. */
export function presentReaction(view: {
  id: string;
  reaction: string;
  createdAt: string;
  actor: import("../../db/tables/actors.ts").ActorRecord;
}): Record<string, unknown> {
  return {
    id: view.id,
    createdAt: view.createdAt,
    user: presentUserWithoutCounts({ actor: view.actor }),
    type: view.reaction,
  };
}

/** Misskey `Following`: a follow relation, with an optional packed user. */
export function presentFollowing(view: {
  id: string;
  createdAt: string;
  followeeId: string;
  followerId: string;
  followee?: MisskeyUser;
  follower?: MisskeyUser;
}): Record<string, unknown> {
  return {
    id: view.id,
    createdAt: view.createdAt,
    followeeId: view.followeeId,
    followerId: view.followerId,
    ...(view.followee == null ? {} : { followee: view.followee }),
    ...(view.follower == null ? {} : { follower: view.follower }),
  };
}

/** Misskey `InviteCode`. */
export function presentInviteCode(
  row: {
    id: string;
    code: string;
    expires_at: string | null;
    created_at: string;
    used_at: string | null;
  },
  createdBy: MisskeyUser | null = null,
  usedBy: MisskeyUser | null = null,
): Record<string, unknown> {
  return {
    id: row.id,
    code: row.code,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    createdBy,
    usedBy,
    usedAt: row.used_at,
    used: row.used_at != null,
  };
}
