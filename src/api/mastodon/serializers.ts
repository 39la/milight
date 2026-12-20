import type { ActorRecord } from "../../db/tables/actors.ts";
import type { PostRecord } from "../../db/tables/posts.ts";
import type { AttachmentView } from "../../domain/views.ts";
import { sanitizeRemoteHtml } from "../../lib/html.ts";

export interface MastodonAccount {
  id: string;
  username: string;
  acct: string;
  display_name: string;
  locked: boolean;
  bot: boolean;
  discoverable: boolean;
  group: boolean;
  created_at: string;
  note: string;
  url: string;
  avatar: string;
  avatar_static: string;
  header: string;
  header_static: string;
  followers_count: number;
  following_count: number;
  statuses_count: number;
  last_status_at: string | null;
  noindex: boolean;
  emojis: unknown[];
  roles: unknown[];
  fields: unknown[];
}

export interface AccountCounts {
  followers: number;
  following: number;
  statuses: number;
  lastStatusAt: string | null;
}

export function serializeAccount(
  actor: ActorRecord,
  origin: string,
  counts: AccountCounts,
  emojis: Record<string, string> = {},
): MastodonAccount {
  // TODO: locked/discoverable/noindex and fields are fixed placeholders here;
  // some source fields are also fixed (see serializeCredentialSource).
  const local = actor.domain == null;
  const username = actor.preferred_username;
  const acct = local ? username : `${username}@${actor.domain}`;
  const url =
    actor.url ?? actor.uri ?? `${origin}/@${encodeURIComponent(username)}`;
  return {
    id: actor.id,
    username,
    acct,
    display_name: actor.name || username,
    locked: false,
    bot: actor.type !== "Person",
    discoverable: true,
    group: actor.type === "Group",
    created_at: actor.created_at,
    note: sanitizeRemoteHtml(actor.summary),
    url,
    avatar: actor.icon_url ?? "",
    avatar_static: actor.icon_url ?? "",
    header: actor.image_url ?? "",
    header_static: actor.image_url ?? "",
    followers_count: counts.followers,
    following_count: counts.following,
    statuses_count: counts.statuses,
    last_status_at: counts.lastStatusAt?.slice(0, 10) ?? null,
    noindex: false,
    emojis: serializeEmojis(emojis),
    roles: [],
    fields: [],
  };
}

/**
 * `source` block of `CredentialAccount`. The server has no per-user posting
 * defaults yet, so this mirrors the create defaults.
 */
export function serializeCredentialSource(
  actor: ActorRecord,
): Record<string, unknown> {
  return {
    privacy: "public",
    sensitive: false,
    language: null,
    note: sanitizeRemoteHtml(actor.summary),
    fields: [],
    follow_requests_count: 0,
  };
}

export interface StatusCounts {
  replies: number;
  reblogs: number;
  favourites: number;
}

export interface StatusViewer {
  favourited: boolean;
  reblogged: boolean;
  bookmarked: boolean;
}

export interface SerializeStatusOptions {
  counts?: StatusCounts;
  viewer?: StatusViewer;
  tags?: Array<{ name: string; url: string }>;
  /** Author of the parent post, when this is a reply. */
  replyToActorId?: string | null;
  files?: AttachmentView[];
  emojis?: Record<string, string>;
}

function mediaType(file: AttachmentView): string {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  if (file.type.startsWith("audio/")) return "audio";
  return "unknown";
}

function serializeMediaAttachment(
  file: AttachmentView,
): Record<string, unknown> {
  return {
    id: file.id,
    type: mediaType(file),
    url: file.url,
    preview_url: file.url,
    remote_url: file.remote ? file.url : null,
    text_url: null,
    meta:
      file.width == null || file.height == null
        ? {}
        : { original: { width: file.width, height: file.height } },
    description: file.comment,
    blurhash: null,
  };
}

function serializeEmojis(
  emojis: Record<string, string> = {},
): Array<Record<string, unknown>> {
  return Object.entries(emojis).map(([shortcode, url]) => ({
    shortcode,
    url,
    static_url: url,
    visible_in_picker: false,
  }));
}

const EMPTY_COUNTS: StatusCounts = { replies: 0, reblogs: 0, favourites: 0 };
const NO_VIEWER: StatusViewer = {
  favourited: false,
  reblogged: false,
  bookmarked: false,
};

/** Internal visibility → Mastodon's `public|unlisted|private|direct`. */
function mastodonVisibility(visibility: string): string {
  return visibility === "followers" ? "private" : visibility;
}

export function serializeStatus(
  post: PostRecord,
  account: MastodonAccount,
  options: SerializeStatusOptions = {},
): Record<string, unknown> {
  // TODO: mentions are always empty and poll is always null.
  const counts = options.counts ?? EMPTY_COUNTS;
  const viewer = options.viewer ?? NO_VIEWER;
  return {
    id: post.id,
    created_at: post.published_at,
    in_reply_to_id: post.in_reply_to_id,
    in_reply_to_account_id: options.replyToActorId ?? null,
    sensitive: post.sensitive === 1,
    spoiler_text:
      post.summary == null
        ? ""
        : post.is_local === 0
          ? sanitizeRemoteHtml(post.summary)
          : post.summary,
    visibility: mastodonVisibility(post.visibility),
    language: post.language,
    uri: post.uri,
    url: post.url ?? post.uri,
    replies_count: counts.replies,
    reblogs_count: counts.reblogs,
    favourites_count: counts.favourites,
    edited_at: post.edited_at,
    content:
      post.is_local === 0
        ? sanitizeRemoteHtml(post.content_html)
        : post.content_html,
    text: post.content_source,
    reblog: null,
    account,
    media_attachments: (options.files ?? []).map(serializeMediaAttachment),
    mentions: [],
    tags: options.tags ?? [],
    emojis: serializeEmojis(options.emojis),
    favourited: viewer.favourited,
    reblogged: viewer.reblogged,
    bookmarked: viewer.bookmarked,
    card: null,
    poll: null,
  };
}

/**
 * Mastodon represents a boost as a status whose `reblog` is the original. The
 * wrapper carries the booster's account and an id of its own so timelines can
 * paginate over boosts and posts in one stream.
 */
export function serializeAnnounceStatus(
  announce: { id: string; created_at: string },
  account: MastodonAccount,
  original: Record<string, unknown>,
  viewer: StatusViewer = NO_VIEWER,
): Record<string, unknown> {
  const visibility = (original.visibility as string | undefined) ?? "public";
  return {
    id: announce.id,
    created_at: announce.created_at,
    in_reply_to_id: null,
    in_reply_to_account_id: null,
    sensitive: false,
    spoiler_text: "",
    visibility,
    language: (original.language as string | null | undefined) ?? null,
    uri: original.uri,
    url: original.url ?? original.uri,
    replies_count: 0,
    reblogs_count: 0,
    favourites_count: 0,
    edited_at: null,
    content: "",
    text: null,
    reblog: original,
    account,
    media_attachments: [],
    mentions: [],
    tags: [],
    emojis: [],
    favourited: false,
    reblogged: viewer.reblogged,
    bookmarked: false,
    card: null,
    poll: null,
  };
}

/** `GET/POST /api/v1/markers` response body. */
export function serializeMarkers(
  rows: Array<{ timeline: string; last_read_id: string; updated_at: string }>,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  for (const row of rows) {
    body[row.timeline] = {
      last_read_id: row.last_read_id,
      version: 1,
      updated_at: row.updated_at,
    };
  }
  return body;
}

/** `GET /api/v1/accounts/relationships` entry. */
// TODO: showing_reblogs, notifying, languages, and domain_blocking are fixed.
export function serializeRelationship(view: {
  id: string;
  following: boolean;
  followedBy: boolean;
  requested: boolean;
  blocking: boolean;
  muting: boolean;
}): Record<string, unknown> {
  return {
    id: view.id,
    following: view.following,
    showing_reblogs: true,
    notifying: false,
    languages: null,
    followed_by: view.followedBy,
    blocking: view.blocking,
    blocked_by: false,
    muting: view.muting,
    muting_notifications: false,
    requested: view.requested,
    domain_blocking: false,
    endorsed: false,
  };
}
