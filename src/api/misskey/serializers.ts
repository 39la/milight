import { htmlToMfm, htmlToText, sanitizeRemoteHtml } from "../../lib/html.ts";
import type { entities } from "misskey-js";

import type { MisskeyCounts } from "../../domain/accounts.ts";
import type { ActorRecord } from "../../db/tables/actors.ts";
import type { PostRecord } from "../../db/tables/posts.ts";
import type { UserRecord } from "../../db/tables/users.ts";

/**
 * Misskey's published API DTOs. These are type-only imports from the
 * `misskey-js` release that matches `frontend/misskey/lock.json`, so drift from
 * the bundled official client fails at typecheck time instead of at runtime.
 *
 * `MisskeyUser` is the public (not-me) shape. Fields that only appear in
 * `/api/i` (`MeDetailed`) are added by `presentMe`, not here.
 */
export type MisskeyUser = entities.UserDetailedNotMe;
export type MisskeyNote = entities.Note;
export type MisskeyDriveFile = entities.DriveFile;
export type MisskeyMe = entities.MeDetailed;

/**
 * Misskey models notification read state on the server but does not include it
 * in the published DTO. milight returns it so one response can drive the
 * unread badge and `readAllNotifications` flows.
 */
export type MisskeyNotification = entities.Notification & {
  isRead: boolean;
};

export type { MisskeyCounts };

function visibilitySetting(
  value: string | undefined,
): "public" | "followers" | "private" {
  return value === "followers" || value === "private" ? value : "public";
}

export function serializeUser(
  actor: ActorRecord,
  counts: MisskeyCounts,
  profile?: UserRecord | null,
  emojis: Record<string, string> = {},
): MisskeyUser {
  // TODO: avatarBlurhash/bannerBlurhash, isSilenced/isSuspended, onlineStatus,
  // badgeRoles, verifiedLinks, movedTo, pinnedNotes, roles, and chat fields are
  // fixed placeholders; avatarDecorations is always [].
  const avatarUrl =
    actor.icon_url ??
    (actor.uri == null
      ? ""
      : `${new URL(actor.uri).origin}/identicon/${encodeURIComponent(
          `${actor.preferred_username}@${actor.domain ?? new URL(actor.uri).host}`,
        )}`);
  const displayName =
    profile == null
      ? actor.name
      : profile.display_name === ""
        ? null
        : profile.display_name;
  return {
    id: actor.id,
    name: displayName,
    username: actor.preferred_username,
    host: actor.domain,
    url: actor.url ?? actor.uri,
    uri: actor.uri,
    avatarUrl,
    avatarBlurhash: null,
    bannerUrl: actor.image_url ?? null,
    bannerBlurhash: null,
    avatarDecorations: [],
    isBot: profile == null ? actor.type !== "Person" : profile.is_bot === 1,
    isCat: profile?.is_cat === 1,
    isLocked: profile?.is_locked === 1 || actor.is_locked === 1,
    isSilenced: false,
    isSuspended: false,
    emojis,
    onlineStatus: "unknown",
    badgeRoles: [],
    createdAt: actor.created_at,
    updatedAt: actor.updated_at,
    description:
      profile == null
        ? sanitizeRemoteHtml(actor.summary)
        : profile.bio === ""
          ? null
          : profile.bio,
    location:
      profile == null
        ? null
        : profile.location === ""
          ? null
          : profile.location,
    birthday: profile?.birthday ?? actor.birthday ?? null,
    lang: profile?.lang ?? null,
    fields: profile?.fields ?? actor.fields,
    verifiedLinks: [],
    movedTo: null,
    memo: null,
    alsoKnownAs: profile?.also_known_as ?? [],
    lastFetchedAt: null,
    pinnedNoteIds: [],
    pinnedNotes: [],
    pinnedPageId: null,
    pinnedPage: null,
    publicReactions: profile?.public_reactions !== 0,
    followingVisibility: visibilitySetting(profile?.following_visibility),
    followersVisibility: visibilitySetting(profile?.followers_visibility),
    chatScope: "none",
    canChat: false,
    roles: [],
    followersCount: counts.followers,
    followingCount: counts.following,
    notesCount: counts.notes,
  };
}

export function misskeyVisibility(
  visibility: string,
): MisskeyNote["visibility"] {
  switch (visibility) {
    case "unlisted":
      return "home";
    case "followers":
      return "followers";
    case "direct":
      return "specified";
    default:
      return "public";
  }
}

export interface NoteContext {
  reactionCount?: number;
  reactions?: Record<string, number>;
  myReaction?: string | null;
  renoteCount?: number;
  repliesCount?: number;
  renote?: MisskeyNote | null;
  files?: MisskeyDriveFile[];
  emojis?: Record<string, string>;
  reactionEmojis?: Record<string, string>;
  poll?: MisskeyNote["poll"];
}

export function serializeNote(
  post: PostRecord,
  user: MisskeyUser,
  context: NoteContext = {},
): MisskeyNote {
  const reactionAcceptance =
    post.reaction_acceptance as MisskeyNote["reactionAcceptance"];
  const content =
    post.is_local === 0
      ? sanitizeRemoteHtml(post.content_html)
      : post.content_html;
  const text =
    post.content_source ??
    (post.is_local === 1 ? htmlToText(content) : htmlToMfm(content));
  return {
    id: post.id,
    createdAt: post.published_at,
    userId: post.actor_id,
    user,
    text: text === "" ? null : text,
    cw:
      post.summary == null
        ? null
        : post.is_local === 0
          ? sanitizeRemoteHtml(post.summary)
          : post.summary,
    visibility: misskeyVisibility(post.visibility),
    localOnly: post.local_only === 1,
    reactionAcceptance,
    ...(post.visibility === "direct"
      ? { visibleUserIds: post.visible_actor_ids }
      : {}),
    renoteCount: context.renoteCount ?? 0,
    repliesCount: context.repliesCount ?? 0,
    reactionCount: context.reactionCount ?? 0,
    reactions: context.reactions ?? {},
    ...(context.poll == null ? {} : { poll: context.poll, hasPoll: true }),
    myReaction: context.myReaction ?? null,
    reactionEmojis: context.reactionEmojis ?? {},
    emojis: context.emojis ?? {},
    fileIds: (context.files ?? []).map((file) => file.id),
    files: context.files ?? [],
    replyId: post.in_reply_to_id,
    renoteId: post.renote_id,
    ...(context.renote == null ? {} : { renote: context.renote }),
    ...(post.is_local === 1
      ? {}
      : { uri: post.uri, url: post.url ?? post.uri }),
  };
}
