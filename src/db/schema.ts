import { desc, sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  customType,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
} from "drizzle-orm/sqlite-core";

/**
 * The authoritative D1 schema. `src/db/schema.ts` is the only definition;
 * this repository does not track migration files. Each instance generates and
 * applies its own migrations with `drizzle-kit generate` and
 * `cf d1 migrations apply`, and tests build their database from this file.
 *
 * IDs are ULIDs stored as `TEXT`, timestamps are ISO 8601 UTC `TEXT`, booleans
 * are `INTEGER` 0/1, and JSON is `TEXT` unless a column needs to be queried.
 *
 * Property names intentionally match the column names. Rows therefore keep the
 * snake_case shape the rest of the server already uses, with no mapping layer
 * between D1 and the API serializers.
 */

/**
 * `BLOB` must round-trip as `ArrayBuffer` in SQLite but D1 accepts and returns
 * `ArrayBuffer`/`Uint8Array` values. The custom type keeps the application
 * layer on `Uint8Array` and avoids leaking Node's `Buffer` into the API.
 */
const bytes = customType<{
  data: Uint8Array;
  driverData: ArrayBuffer | Uint8Array;
}>({
  dataType() {
    return "blob";
  },
  fromDriver(value) {
    return value instanceof Uint8Array ? value : new Uint8Array(value);
  },
  toDriver(value) {
    return value;
  },
});

export interface ProfileField {
  name: string;
  value: string;
}

export type NotificationRecieveConfigValue =
  | {
      type:
        | "all"
        | "following"
        | "follower"
        | "mutualFollow"
        | "followingOrFollower"
        | "never";
    }
  | { type: "list"; userListId: string };

export type NotificationRecieveConfig = Record<
  string,
  NotificationRecieveConfigValue
>;

/** Misskey poll stored on a note. Votes live in `poll_votes`. */
export interface PollPayload {
  choices: string[];
  multiple: boolean;
  /** Unix milliseconds, or null for no expiry. */
  expiresAt: number | null;
}

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  username: text("username").notNull().unique(),
  display_name: text("display_name").notNull().default(""),
  bio: text("bio").notNull().default(""),
  location: text("location").notNull().default(""),
  birthday: text("birthday"),
  lang: text("lang"),
  /** Profile fields (`[{ name, value }]`), as exposed by `users/show`. */
  fields: text("fields", { mode: "json" })
    .$type<ProfileField[]>()
    .notNull()
    .default([]),
  is_bot: integer("is_bot").notNull().default(0),
  is_cat: integer("is_cat").notNull().default(0),
  is_locked: integer("is_locked").notNull().default(0),
  no_crawle: integer("no_crawle").notNull().default(0),
  prevent_ai_learning: integer("prevent_ai_learning").notNull().default(0),
  is_explorable: integer("is_explorable").notNull().default(1),
  hide_online_status: integer("hide_online_status").notNull().default(0),
  following_visibility: text("following_visibility")
    .notNull()
    .default("public"),
  followers_visibility: text("followers_visibility")
    .notNull()
    .default("public"),
  public_reactions: integer("public_reactions").notNull().default(1),
  also_known_as: text("also_known_as", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default([]),
  memo: text("memo"),
  followed_message: text("followed_message"),
  notification_recieve_config: text("notification_recieve_config", {
    mode: "json",
  })
    .$type<NotificationRecieveConfig>()
    .notNull()
    .default({}),
  avatar_file_id: text("avatar_file_id"),
  banner_file_id: text("banner_file_id"),
  logged_in_dates: text("logged_in_dates", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default([]),
  is_admin: integer("is_admin").notNull().default(0),
  is_suspended: integer("is_suspended").notNull().default(0),
  created_at: text("created_at").notNull(),
  updated_at: text("updated_at").notNull(),
});

export const actor_keys = sqliteTable(
  "actor_keys",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key_type: text("key_type").notNull(),
    public_jwk: text("public_jwk").notNull(),
    private_jwk: text("private_jwk").notNull(),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.key_type] }),
    index("idx_actor_keys_user_id").on(table.user_id),
  ],
);

/**
 * Fedify's `WorkersD1KvStore` schema. Fedify reads and writes these tables
 * directly, so they stay part of the same migration stream.
 */
export const fedify_kv = sqliteTable(
  "fedify_kv",
  {
    key: text("key").primaryKey(),
    value: text("value").notNull(),
    expires: integer("expires"),
  },
  (table) => [index("idx_fedify_kv_expires").on(table.expires)],
);

export const fedify_kv_atomic = sqliteTable("fedify_kv_atomic", {
  singleton: integer("singleton").primaryKey(),
  cutoff: integer("cutoff").notNull(),
  matched: integer("matched").notNull(),
});

export const actors = sqliteTable(
  "actors",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .unique()
      .references(() => users.id, {
        onDelete: "cascade",
      }),
    type: text("type").notNull().default("Person"),
    preferred_username: text("preferred_username").notNull(),
    domain: text("domain"),
    uri: text("uri").unique(),
    url: text("url"),
    name: text("name").notNull().default(""),
    summary: text("summary").notNull().default(""),
    inbox_url: text("inbox_url"),
    outbox_url: text("outbox_url"),
    followers_url: text("followers_url"),
    following_url: text("following_url"),
    liked_url: text("liked_url"),
    featured_url: text("featured_url"),
    shared_inbox_url: text("shared_inbox_url"),
    public_key_id: text("public_key_id"),
    public_key_pem: text("public_key_pem"),
    icon_url: text("icon_url"),
    image_url: text("image_url"),
    fields: text("fields", { mode: "json" })
      .$type<ProfileField[]>()
      .notNull()
      .default([]),
    is_locked: integer("is_locked").notNull().default(0),
    birthday: text("birthday"),
    raw_json: text("raw_json"),
    fetched_at: text("fetched_at"),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "actors_type_check",
      sql`${table.type} in ('Person', 'Service', 'Application', 'Group', 'Organization')`,
    ),
    unique("actors_domain_username_unique").on(
      table.domain,
      table.preferred_username,
    ),
    index("idx_actors_domain").on(table.domain),
    index("idx_actors_username").on(table.preferred_username),
  ],
);

/**
 * Uploaded media. Objects live in R2 under `key`; `url` is the canonical
 * same-origin URL the Misskey client should use.
 */
export const files = sqliteTable(
  "files",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull(),
    size: integer("size").notNull(),
    key: text("key").notNull(),
    url: text("url").notNull(),
    is_sensitive: integer("is_sensitive").notNull().default(0),
    caption: text("caption"),
    width: integer("width"),
    height: integer("height"),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    index("idx_files_user").on(table.user_id, desc(table.created_at)),
  ],
);

/** Local custom emoji. `file_id` points at an R2-backed upload. */
export const custom_emojis = sqliteTable("custom_emojis", {
  name: text("name").primaryKey(),
  file_id: text("file_id")
    .notNull()
    .references(() => files.id, { onDelete: "cascade" }),
  category: text("category"),
  aliases: text("aliases", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default([]),
  license: text("license"),
  is_sensitive: integer("is_sensitive").notNull().default(0),
  local_only: integer("local_only").notNull().default(0),
  role_ids: text("role_ids", { mode: "json" })
    .$type<string[]>()
    .notNull()
    .default([]),
  created_at: text("created_at").notNull(),
});

export const posts = sqliteTable(
  "posts",
  {
    id: text("id").primaryKey(),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    uri: text("uri").notNull().unique(),
    url: text("url"),
    type: text("type").notNull().default("Note"),
    content_html: text("content_html").notNull().default(""),
    content_source: text("content_source"),
    summary: text("summary"),
    sensitive: integer("sensitive").notNull().default(0),
    visibility: text("visibility").notNull().default("public"),
    /** Misskey `localOnly`: keep the note off ActivityPub delivery. */
    local_only: integer("local_only").notNull().default(0),
    /**
     * Actor ids allowed to read a `direct` (Misskey `specified`) note.
     * User ids received from the client are resolved to actors on write; the
     * DTO maps local actors back to user ids.
     */
    visible_actor_ids: text("visible_actor_ids", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default([]),
    reaction_acceptance: text("reaction_acceptance"),
    poll: text("poll", { mode: "json" }).$type<PollPayload | null>(),
    language: text("language"),
    published_at: text("published_at").notNull(),
    edited_at: text("edited_at"),
    deleted_at: text("deleted_at"),
    in_reply_to_id: text("in_reply_to_id").references(
      (): AnySQLiteColumn => posts.id,
      { onDelete: "set null" },
    ),
    in_reply_to_uri: text("in_reply_to_uri"),
    /** Quote target. Pure renotes are rows in `announces`, not posts. */
    renote_id: text("renote_id").references((): AnySQLiteColumn => posts.id, {
      onDelete: "set null",
    }),
    raw_json: text("raw_json"),
    is_local: integer("is_local").notNull().default(0),
    created_at: text("created_at").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "posts_type_check",
      sql`${table.type} in ('Note', 'Question', 'Page', 'Article')`,
    ),
    check(
      "posts_visibility_check",
      sql`${table.visibility} in ('public', 'unlisted', 'followers', 'direct')`,
    ),
    index("idx_posts_actor_published").on(
      table.actor_id,
      desc(table.published_at),
    ),
    index("idx_posts_public_published")
      .on(table.visibility, desc(table.published_at))
      .where(sql`${table.deleted_at} is null`),
    index("idx_posts_local_public")
      .on(desc(table.published_at))
      .where(
        sql`${table.deleted_at} is null and ${table.is_local} = 1 and ${table.visibility} in ('public', 'unlisted')`,
      ),
    index("idx_posts_reply").on(table.in_reply_to_id),
    index("idx_posts_renote").on(table.renote_id),
  ],
);

export const note_files = sqliteTable(
  "note_files",
  {
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    file_id: text("file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.post_id, table.file_id] }),
    index("idx_note_files_post").on(table.post_id, table.position),
  ],
);

export const follows = sqliteTable(
  "follows",
  {
    id: text("id").primaryKey(),
    follower_id: text("follower_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    followee_id: text("followee_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    state: text("state").notNull().default("pending"),
    uri: text("uri").unique(),
    /** `normal` / `none`; null means the upstream default. */
    notify: text("notify"),
    with_replies: integer("with_replies").notNull().default(0),
    created_at: text("created_at").notNull(),
    accepted_at: text("accepted_at"),
  },
  (table) => [
    check(
      "follows_state_check",
      sql`${table.state} in ('pending', 'accepted', 'rejected')`,
    ),
    unique("follows_follower_followee_unique").on(
      table.follower_id,
      table.followee_id,
    ),
    index("idx_follows_follower").on(table.follower_id, table.state),
    index("idx_follows_followee").on(table.followee_id, table.state),
  ],
);

/**
 * Local equivalents of Mastodon's favourite and boost, plus bookmarks. Remote
 * actors own favourites and announces too: `actor_id` is whoever acted, and
 * `uri` is the ActivityPub activity id for outbound undo.
 */
export const favourites = sqliteTable(
  "favourites",
  {
    id: text("id").primaryKey(),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    uri: text("uri").notNull(),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    unique("favourites_actor_post_unique").on(table.actor_id, table.post_id),
    index("idx_favourites_post").on(table.post_id),
  ],
);

export const announces = sqliteTable(
  "announces",
  {
    id: text("id").primaryKey(),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    uri: text("uri").notNull(),
    local_only: integer("local_only").notNull().default(0),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    unique("announces_actor_post_unique").on(table.actor_id, table.post_id),
    index("idx_announces_post").on(table.post_id),
  ],
);

/**
 * Misskey emoji reactions. One reaction per actor per note, stored as the raw
 * string the client sent (a unicode emoji or `:shortcode:`).
 */
/** Votes on a Misskey poll. One row per actor and choice. */
export const poll_votes = sqliteTable(
  "poll_votes",
  {
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    choice: integer("choice").notNull(),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.post_id, table.actor_id, table.choice] }),
    index("idx_poll_votes_post").on(table.post_id),
  ],
);

export const reactions = sqliteTable(
  "reactions",
  {
    id: text("id").primaryKey(),
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    reaction: text("reaction").notNull(),
    /** ActivityPub `EmojiReact` URI, for the matching Undo. */
    uri: text("uri"),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    unique("reactions_post_actor_unique").on(table.post_id, table.actor_id),
    index("idx_reactions_post").on(table.post_id),
    index("idx_reactions_actor").on(table.actor_id, desc(table.created_at)),
  ],
);

export const bookmarks = sqliteTable(
  "bookmarks",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.post_id] }),
    index("idx_bookmarks_user").on(table.user_id, desc(table.created_at)),
  ],
);

/**
 * `post_tags` keeps hashtags queryable for tag timelines. Tags are stored
 * lowercased without the leading `#`, one row per hashtag.
 */
export const post_tags = sqliteTable(
  "post_tags",
  {
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.post_id, table.tag] }),
    index("idx_post_tags_tag").on(table.tag),
  ],
);

/**
 * Attachments received from a remote Note. Local uploads live in `note_files`
 * and R2; remote media is only referenced by URL.
 */
/** Actors mentioned by a note (or addressed by a `specified` note). */
export const post_mentions = sqliteTable(
  "post_mentions",
  {
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    actor_uri: text("actor_uri").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.post_id, table.actor_uri] }),
    index("idx_post_mentions_actor").on(table.actor_uri),
  ],
);

export const post_attachments = sqliteTable(
  "post_attachments",
  {
    post_id: text("post_id")
      .notNull()
      .references(() => posts.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    url: text("url").notNull(),
    media_type: text("media_type").notNull(),
    name: text("name").notNull().default(""),
    width: integer("width"),
    height: integer("height"),
    blurhash: text("blurhash"),
    is_sensitive: integer("is_sensitive").notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.post_id, table.position] }),
    index("idx_post_attachments_post").on(table.post_id, table.position),
  ],
);

/**
 * Custom emoji discovered in remote Actor / Note / EmojiReact tags, keyed by
 * the origin domain and shortcode.
 */
export const remote_emojis = sqliteTable(
  "remote_emojis",
  {
    domain: text("domain").notNull(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.domain, table.name] }),
    index("idx_remote_emojis_domain").on(table.domain),
  ],
);

/**
 * Cached NodeInfo / instance metadata. The actors table remains the source of
 * truth for which instances are known; this table only fills in metadata.
 */
export const instances = sqliteTable(
  "instances",
  {
    domain: text("domain").primaryKey(),
    software_name: text("software_name"),
    software_version: text("software_version"),
    name: text("name"),
    description: text("description"),
    open_registrations: integer("open_registrations"),
    users_count: integer("users_count"),
    notes_count: integer("notes_count"),
    icon_url: text("icon_url"),
    favicon_url: text("favicon_url"),
    theme_color: text("theme_color"),
    maintainer_name: text("maintainer_name"),
    maintainer_email: text("maintainer_email"),
    is_not_responding: integer("is_not_responding").notNull().default(0),
    info_updated_at: text("info_updated_at").notNull(),
    latest_request_received_at: text("latest_request_received_at"),
  },
  (table) => [index("idx_instances_updated").on(table.info_updated_at)],
);

/** Mastodon notifications for local users. */
export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    post_id: text("post_id").references(() => posts.id, {
      onDelete: "cascade",
    }),
    /** Misskey reaction string for `type = 'reaction'`. */
    reaction: text("reaction"),
    read_at: text("read_at"),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    check(
      "notifications_type_check",
      sql`${table.type} in ('follow', 'favourite', 'reblog', 'mention', 'reply', 'quote', 'reaction', 'receiveFollowRequest', 'followRequestAccepted')`,
    ),
    index("idx_notifications_user").on(table.user_id, desc(table.created_at)),
  ],
);

/** Last-read position per timeline, as exposed by `/api/v1/markers`. */
/** Per-viewer memo shown on another user's profile. */
export const user_memos = sqliteTable(
  "user_memos",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    target_actor_id: text("target_actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    memo: text("memo").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.target_actor_id] })],
);

export const markers = sqliteTable(
  "markers",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    timeline: text("timeline").notNull(),
    last_read_id: text("last_read_id").notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.timeline] })],
);

/**
 * Misskey's per-account key-value store (`i/registry/*`). The official client
 * keeps account-scoped settings and plugin data here.
 *
 * `scope` is a JSON array serialized as text so composite keys stay a primary
 * key without a separate id. `domain` from the API is not stored: tokens are
 * always local, so the account and scope are enough to separate entries.
 */
export const registry_items = sqliteTable(
  "registry_items",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    value: text("value", { mode: "json" }).notNull(),
    updated_at: text("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.scope, table.key] }),
    index("idx_registry_items_user").on(table.user_id),
  ],
);

/**
 * Achievements claimed by an account (`i/claim-achievement`). Icons and
 * descriptions live in the client; the server only remembers what was
 * unlocked. This is enough for the official client, which reads the list from
 * `/api/i` and stops re-claiming entries it already has.
 */
export const achievements = sqliteTable(
  "achievements",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    unlocked_at: text("unlocked_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.user_id, table.name] })],
);

export const blocks = sqliteTable(
  "blocks",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.actor_id] }),
    index("idx_blocks_user").on(table.user_id),
  ],
);

export const mutes = sqliteTable(
  "mutes",
  {
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actor_id: text("actor_id")
      .notNull()
      .references(() => actors.id, { onDelete: "cascade" }),
    created_at: text("created_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.user_id, table.actor_id] }),
    index("idx_mutes_user").on(table.user_id),
  ],
);

export const activities = sqliteTable(
  "activities",
  {
    id: text("id").primaryKey(),
    uri: text("uri").notNull().unique(),
    actor_id: text("actor_id").references(() => actors.id, {
      onDelete: "set null",
    }),
    type: text("type").notNull(),
    object_uri: text("object_uri"),
    target_uri: text("target_uri"),
    direction: text("direction").notNull(),
    raw_json: text("raw_json"),
    received_at: text("received_at").notNull(),
    status: text("status").notNull().default("processed"),
    error: text("error"),
  },
  (table) => [
    check(
      "activities_direction_check",
      sql`${table.direction} in ('in', 'out')`,
    ),
    check(
      "activities_status_check",
      sql`${table.status} in ('received', 'processed', 'failed', 'ignored')`,
    ),
    index("idx_activities_actor").on(table.actor_id, desc(table.received_at)),
    index("idx_activities_type").on(table.type, desc(table.received_at)),
  ],
);

/**
 * Display data and per-application scope limits for OAuth clients. Grants,
 * codes, and access tokens live in `OAUTH_KV`; only MiAuth tokens use
 * `tokens`.
 */
export const apps = sqliteTable("apps", {
  id: text("id").primaryKey(),
  client_id: text("client_id").notNull().unique(),
  client_secret_hash: text("client_secret_hash").notNull(),
  name: text("name").notNull(),
  /** JSON array of absolute redirect URIs. */
  redirect_uris: text("redirect_uris").notNull(),
  /** Space-separated scopes. */
  scopes: text("scopes").notNull(),
  website: text("website"),
  created_at: text("created_at").notNull(),
});

export const tokens = sqliteTable(
  "tokens",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token_hash: text("token_hash").notNull().unique(),
    token_prefix: text("token_prefix").notNull(),
    scopes: text("scopes").notNull(),
    last_used_at: text("last_used_at"),
    created_at: text("created_at").notNull(),
  },
  (table) => [index("idx_tokens_user").on(table.user_id)],
);

export const miauth_sessions = sqliteTable(
  "miauth_sessions",
  {
    id: text("id").primaryKey(),
    app_name: text("app_name"),
    callback: text("callback"),
    scopes: text("scopes").notNull(),
    user_id: text("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    approved_at: text("approved_at"),
    expires_at: integer("expires_at").notNull(),
    created_at: text("created_at").notNull(),
  },
  (table) => [index("idx_miauth_expires").on(table.expires_at)],
);

export const login_sessions = sqliteTable(
  "login_sessions",
  {
    token_hash: text("token_hash").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expires_at: integer("expires_at").notNull(),
    created_at: text("created_at").notNull(),
  },
  (table) => [index("idx_login_sessions_expires").on(table.expires_at)],
);

export const webauthn_credentials = sqliteTable(
  "webauthn_credentials",
  {
    id: text("id").primaryKey(),
    user_id: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** base64url */
    credential_id: text("credential_id").notNull().unique(),
    /** COSE key returned by the authenticator. */
    public_key: bytes("public_key").notNull(),
    counter: integer("counter").notNull().default(0),
    /** Comma-separated hints. */
    transports: text("transports"),
    /** `singleDevice` or `multiDevice`. */
    device_type: text("device_type").notNull(),
    backed_up: integer("backed_up").notNull().default(0),
    name: text("name"),
    created_at: text("created_at").notNull(),
    last_used_at: text("last_used_at"),
  },
  (table) => [index("idx_webauthn_credentials_user").on(table.user_id)],
);

export const webauthn_challenges = sqliteTable(
  "webauthn_challenges",
  {
    id: text("id").primaryKey(),
    /** base64url */
    challenge: text("challenge").notNull(),
    user_id: text("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    /** `registration` or `authentication`. */
    kind: text("kind").notNull(),
    /** Pending username for a registration challenge. */
    username: text("username"),
    /** Relative path for the login flow. */
    return_to: text("return_to"),
    expires_at: integer("expires_at").notNull(),
    created_at: text("created_at").notNull(),
  },
  (table) => [index("idx_webauthn_challenges_expires").on(table.expires_at)],
);

/**
 * Single-use invitation codes for invite-only registration
 * (`OPEN_REGISTRATIONS=false`).
 *
 * Codes are seeded by the operator with direct SQL; there is no admin API or
 * CLI yet. `expires_at` is optional. A code is consumed in the same request
 * that creates the account.
 */
export const invitations = sqliteTable(
  "invitations",
  {
    id: text("id").primaryKey(),
    code: text("code").notNull().unique(),
    created_by_id: text("created_by_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    used_by_id: text("used_by_id").references(() => users.id, {
      onDelete: "set null",
    }),
    created_at: text("created_at").notNull(),
    expires_at: text("expires_at"),
    used_at: text("used_at"),
  },
  (table) => [
    index("idx_invitations_expires").on(table.expires_at),
    index("idx_invitations_creator").on(table.created_by_id, table.created_at),
  ],
);
