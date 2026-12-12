import { describe, test } from "vite-plus/test";

import type { ActorRecord } from "../../src/db/tables/actors.ts";
import type { PostRecord } from "../../src/db/tables/posts.ts";
import type { UserRecord } from "../../src/db/tables/users.ts";
import {
  misskeyVisibility,
  serializeNote,
  serializeUser,
} from "../../src/api/misskey/serializers.ts";

const actor = {
  id: "actor-1",
  user_id: "user-1",
  type: "Person",
  preferred_username: "alice",
  domain: null,
  uri: "https://example.test/users/alice",
  url: "https://example.test/@alice",
  name: "Alice",
  summary: "bio",
  inbox_url: null,
  outbox_url: null,
  followers_url: null,
  following_url: null,
  liked_url: null,
  featured_url: null,
  shared_inbox_url: null,
  public_key_id: null,
  public_key_pem: null,
  icon_url: null,
  image_url: null,
  fields: [],
  is_locked: 0,
  birthday: null,
  raw_json: null,
  fetched_at: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
} as unknown as ActorRecord;

const user = {
  id: "user-1",
  username: "alice",
  display_name: "Alice",
  bio: "bio",
  location: "Tokyo",
  birthday: null,
  lang: null,
  fields: [],
  is_bot: 0,
  is_cat: 0,
  is_locked: 0,
  no_crawle: 0,
  prevent_ai_learning: 0,
  is_explorable: 1,
  hide_online_status: 0,
  memo: null,
  is_admin: 0,
  is_suspended: 0,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
} as unknown as UserRecord;

const post = {
  id: "post-1",
  actor_id: actor.id,
  uri: "https://example.test/notes/1",
  url: "https://example.test/notes/1",
  type: "Note",
  content_html: "<p>Hello <strong>world</strong> &amp; friends</p>",
  content_source: "Hello **world** & friends",
  summary: null,
  sensitive: 0,
  visibility: "public",
  language: null,
  published_at: "2026-01-01T00:00:00.000Z",
  edited_at: null,
  deleted_at: null,
  in_reply_to_id: null,
  in_reply_to_uri: null,
  renote_id: null,
  raw_json: null,
  is_local: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
} as unknown as PostRecord;

const counts = { followers: 10, following: 20, notes: 30 };
const serializedUser = serializeUser(actor, counts, user);

describe("misskey serializers", () => {
  test("serializeUser", async ({ bench }) => {
    await bench("serializeUser", () => {
      serializeUser(actor, counts, user);
    }).run({ time: 500, warmupTime: 100 });
  });

  test("serializeNote", async ({ bench }) => {
    await bench("serializeNote", () => {
      serializeNote(post, serializedUser, {
        reactionCount: 3,
        renoteCount: 1,
        repliesCount: 2,
      });
    }).run({ time: 500, warmupTime: 100 });
  });

  test("misskeyVisibility", async ({ bench }) => {
    await bench("misskeyVisibility", () => {
      misskeyVisibility("followers");
    }).run({ time: 500, warmupTime: 100 });
  });
});
