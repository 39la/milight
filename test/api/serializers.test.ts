import { describe, expect, it } from "vite-plus/test";

import {
  serializeAccount,
  serializeStatus,
} from "../../src/api/mastodon/serializers.ts";
import {
  serializeMeta,
  serializeMisskeyStats,
} from "../../src/api/misskey/meta.ts";
import {
  misskeyVisibility,
  serializeNote,
  serializeUser,
} from "../../src/api/misskey/serializers.ts";
import type { ActorRecord } from "../../src/db/tables/actors.ts";
import type { PostRecord } from "../../src/db/tables/posts.ts";
import type { Env } from "../../src/env.ts";
import { htmlToText } from "../../src/lib/html.ts";

const actor: ActorRecord = {
  id: "actor-1",
  user_id: "user-1",
  type: "Person",
  preferred_username: "alice",
  domain: null,
  uri: "https://example.com/users/alice",
  url: "https://example.com/@alice",
  name: "Alice",
  summary: "hello",
  inbox_url: "https://example.com/users/alice/inbox",
  outbox_url: "https://example.com/users/alice/outbox",
  followers_url: "https://example.com/users/alice/followers",
  following_url: "https://example.com/users/alice/following",
  liked_url: null,
  featured_url: null,
  shared_inbox_url: "https://example.com/inbox",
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
};

const post: PostRecord = {
  id: "01POST",
  actor_id: actor.id,
  uri: "https://example.com/users/alice/statuses/01POST",
  url: "https://example.com/@alice/01POST",
  type: "Note",
  content_html: "<p>Hello &amp; welcome</p><p>line two</p>",
  content_source: "Hello & welcome\n\nline two",
  summary: null,
  sensitive: 0,
  visibility: "public",
  local_only: 0,
  visible_actor_ids: [],
  reaction_acceptance: null,
  poll: null,
  language: null,
  published_at: "2026-01-02T00:00:00.000Z",
  edited_at: null,
  deleted_at: null,
  in_reply_to_id: null,
  in_reply_to_uri: null,
  renote_id: null,
  raw_json: null,
  is_local: 1,
  created_at: "2026-01-02T00:00:00.000Z",
  updated_at: "2026-01-02T00:00:00.000Z",
};

describe("Mastodon serializers", () => {
  it("builds a local account with a bare acct", () => {
    const account = serializeAccount(actor, "https://example.com", {
      followers: 2,
      following: 3,
      statuses: 4,
      lastStatusAt: post.published_at,
    });
    expect(account.acct).toBe("alice");
    expect(account.last_status_at).toBe("2026-01-02");
    expect(account.followers_count).toBe(2);
  });

  it("qualifies remote accounts with their domain", () => {
    const account = serializeAccount(
      { ...actor, domain: "remote.example" },
      "https://example.com",
      { followers: 0, following: 0, statuses: 0, lastStatusAt: null },
    );
    expect(account.acct).toBe("alice@remote.example");
    expect(account.last_status_at).toBeNull();
  });

  it("serializes a status with the account", () => {
    const account = serializeAccount(actor, "https://example.com", {
      followers: 0,
      following: 0,
      statuses: 1,
      lastStatusAt: post.published_at,
    });
    const status = serializeStatus(post, account);
    expect(status).toMatchObject({
      id: "01POST",
      content: post.content_html,
      visibility: "public",
      account,
    });
  });
});

describe("Misskey serializers", () => {
  it("maps internal visibility to Misskey names", () => {
    expect(misskeyVisibility("public")).toBe("public");
    expect(misskeyVisibility("unlisted")).toBe("home");
    expect(misskeyVisibility("followers")).toBe("followers");
    expect(misskeyVisibility("direct")).toBe("specified");
  });

  it("embeds a user and the source text in a note", () => {
    const user = serializeUser(actor, {
      followers: 2,
      following: 3,
      notes: 4,
    });
    const note = serializeNote(post, user);
    expect(note).toMatchObject({
      id: "01POST",
      userId: actor.id,
      text: post.content_source,
      visibility: "public",
      user,
    });
  });

  it("falls back to plain text for remote notes without a source", () => {
    const note = serializeNote(
      { ...post, content_source: null },
      serializeUser(actor, {
        followers: 0,
        following: 0,
        notes: 0,
      }),
    );
    expect(note.text).toBe("Hello & welcome\n\nline two");
  });

  it("serializes meta and stats with instance values", () => {
    const env = { INSTANCE_NAME: "Test", SOFTWARE_VERSION: "9.9.9" } as Env;
    const stats = {
      users: 1,
      notes: 2,
      localNotes: 2,
      domains: 3,
      reactions: 4,
      replies: 5,
      renotes: 6,
    };
    expect(serializeMeta(env, "https://example.com", stats)).toMatchObject({
      name: "Test",
      version: "9.9.9",
      uri: "https://example.com",
      notesCount: 2,
      usersCount: 1,
    });
    expect(serializeMisskeyStats(stats)).toMatchObject({
      notesCount: 2,
      usersCount: 1,
      instancesCount: 3,
      reactionsCount: 4,
      repliesCount: 5,
      renotesCount: 6,
    });
  });
});

describe("htmlToText", () => {
  it("turns our rendered paragraphs back into text", () => {
    expect(htmlToText("<p>a</p><p>b<br>c</p>")).toBe("a\n\nb\nc");
  });

  it("decodes the entities we emit", () => {
    expect(htmlToText("<p>&lt;tag&gt; &amp; &quot;quote&quot;</p>")).toBe(
      '<tag> & "quote"',
    );
  });
});
