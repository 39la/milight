import type { ActorRecord } from "../../db/tables/actors.ts";
import type { PostRecord } from "../../db/tables/posts.ts";
import type { ProfileField } from "../../db/schema.ts";
import type { UserRecord } from "../../db/tables/users.ts";
import { htmlToText } from "../../lib/html.ts";

export interface MisskeyUser {
  id: string;
  name: string;
  username: string;
  host: string | null;
  url: string | null;
  uri: string | null;
  avatarUrl: string;
  avatarBlurhash: null;
  bannerUrl: string | null;
  bannerBlurhash: null;
  avatarDecorations: unknown[];
  isBot: boolean;
  isCat: boolean;
  isLocked: boolean;
  isSilenced: boolean;
  isSuspended: boolean;
  emoji: Record<string, string>;
  onlineStatus: string;
  badgeRoles: unknown[];
  accountId: string;
  createdAt: string;
  updatedAt: string;
  description: string;
  location: string;
  birthday: string | null;
  lang: string | null;
  fields: ProfileField[];
  verifiedLinks: string[];
  movedTo: null;
  alsoKnownAs: null;
  lastFetchedAt: null;
  pinnedNoteIds: string[];
  pinnedNotes: unknown[];
  pinnedPageId: null;
  pinnedPage: null;
  publicReactions: boolean;
  followingVisibility: "public";
  followersVisibility: "public";
  chatScope: "none";
  canChat: boolean;
  roles: unknown[];
  noCrawle: boolean;
  preventAiLearning: boolean;
  isExplorable: boolean;
  hideOnlineStatus: boolean;
  followersCount: number;
  followingCount: number;
  notesCount: number;
}

import type { MisskeyCounts } from "../../domain/accounts.ts";

export type { MisskeyCounts };

export function serializeUser(
  actor: ActorRecord,
  counts: MisskeyCounts,
  profile?: UserRecord | null,
): MisskeyUser {
  return {
    id: actor.id,
    name: actor.name || actor.preferred_username,
    username: actor.preferred_username,
    host: actor.domain,
    url: actor.url ?? actor.uri,
    uri: actor.uri,
    avatarUrl: actor.icon_url ?? "",
    avatarBlurhash: null,
    bannerUrl: actor.image_url ?? null,
    bannerBlurhash: null,
    avatarDecorations: [],
    isBot: profile == null ? actor.type !== "Person" : profile.is_bot === 1,
    isCat: profile?.is_cat === 1,
    isLocked: profile?.is_locked === 1,
    isSilenced: false,
    isSuspended: false,
    emoji: {},
    onlineStatus: "unknown",
    badgeRoles: [],
    accountId: actor.id,
    createdAt: actor.created_at,
    updatedAt: actor.updated_at,
    description: profile?.bio ?? actor.summary,
    location: profile?.location ?? "",
    birthday: profile?.birthday ?? null,
    lang: profile?.lang ?? null,
    fields: profile?.fields ?? [],
    verifiedLinks: [],
    movedTo: null,
    alsoKnownAs: null,
    lastFetchedAt: null,
    pinnedNoteIds: [],
    pinnedNotes: [],
    pinnedPageId: null,
    pinnedPage: null,
    publicReactions: true,
    followingVisibility: "public",
    followersVisibility: "public",
    chatScope: "none",
    canChat: false,
    roles: [],
    noCrawle: profile?.no_crawle === 1,
    preventAiLearning: profile?.prevent_ai_learning === 1,
    isExplorable: profile == null ? true : profile.is_explorable === 1,
    hideOnlineStatus: profile?.hide_online_status === 1,
    followersCount: counts.followers,
    followingCount: counts.following,
    notesCount: counts.notes,
  };
}

export function misskeyVisibility(visibility: string): string {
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
  renote?: Record<string, unknown> | null;
  files?: Record<string, unknown>[];
}

export function serializeNote(
  post: PostRecord,
  user: MisskeyUser,
  context: NoteContext = {},
): Record<string, unknown> {
  return {
    id: post.id,
    createdAt: post.published_at,
    userId: post.actor_id,
    user,
    text: post.content_source ?? htmlToText(post.content_html),
    cw: post.summary,
    visibility: misskeyVisibility(post.visibility),
    renoteCount: context.renoteCount ?? 0,
    repliesCount: context.repliesCount ?? 0,
    reactionCount: context.reactionCount ?? 0,
    reactions: context.reactions ?? {},
    myReaction: context.myReaction ?? null,
    reactionEmojis: {},
    emojis: {},
    fileIds: (context.files ?? []).map((file) => String(file.id)),
    files: context.files ?? [],
    replyId: post.in_reply_to_id,
    renoteId: post.renote_id,
    ...(context.renote == null ? {} : { renote: context.renote }),
    uri: post.uri,
    url: post.url ?? post.uri,
    updatedAt: post.edited_at,
  };
}
