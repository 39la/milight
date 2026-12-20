// SPDX-License-Identifier: AGPL-3.0-or-later

import { env } from "cloudflare:test";
import { ulid } from "ulid";
import { beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import {
  Accept,
  Announce,
  Create,
  Emoji,
  EmojiReact,
  Follow,
  Image,
  Like,
  Note,
  Person,
  PropertyValue,
  PUBLIC_COLLECTION,
  Question,
  Undo,
  Update,
} from "@fedify/vocab";

import { app } from "../../src/app.ts";
import {
  handleAccept,
  handleAnnounce,
  handleCreate,
  handleEmojiReact,
  handleFollow,
  handleLike,
  handleUndo,
  handleUpdate,
} from "../../src/ap/inbox.ts";
import {
  emojiReactActivity,
  postAudience,
  postToAnnounce,
  postToObject,
  postToNote,
  undoEmojiReactActivity,
} from "../../src/ap/objects.ts";
import { buildNoteTags } from "../../src/ap/tags.ts";
import { buildNoteAttachments } from "../../src/ap/attachments.ts";
import {
  findActorByUri,
  upsertRemoteActor,
  type ActorRecord,
} from "../../src/db/tables/actors.ts";
import {
  isResolvableIdentifier,
  resolveRemote,
  resolveRemoteActorByAcct,
} from "../../src/ap/resolve.ts";
import {
  findPostByUri,
  insertPost,
  type PostRecord,
} from "../../src/db/tables/posts.ts";
import { listNotifications } from "../../src/db/tables/notifications.ts";
import { findAnnounce } from "../../src/db/tables/announces.ts";
import {
  findFollowBetween,
  upsertFollow,
} from "../../src/db/tables/follows.ts";
import { listPostAttachments } from "../../src/db/tables/post-attachments.ts";
import { listRemoteEmojiUrls } from "../../src/db/tables/remote-emojis.ts";
import {
  ANONYMOUS,
  loadActorEmojis,
  loadPostView,
} from "../../src/domain/views.ts";
import { presentNote } from "../../src/api/misskey/present.ts";
import { presentStatus } from "../../src/api/mastodon/present.ts";
import { insertFile } from "../../src/db/tables/files.ts";
import { upsertCustomEmoji } from "../../src/db/tables/emojis.ts";
import {
  findReaction,
  setReaction,
} from "../../src/db/tables/emoji-reactions.ts";
import { findFavourite } from "../../src/db/tables/favourites.ts";
import type { UserRecord } from "../../src/db/tables/users.ts";
import {
  createLocalPost,
  PUBLIC_COLLECTION_URI,
} from "../../src/domain/posts.ts";
import {
  resetDb,
  seedLocalActor,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";

const ORIGIN = "https://example.test";

function actor(overrides: Partial<ActorRecord> = {}): ActorRecord {
  return {
    id: "actor-1",
    user_id: "user-1",
    type: "Person",
    preferred_username: "alice",
    domain: null,
    uri: `${ORIGIN}/users/alice`,
    url: `${ORIGIN}/@alice`,
    name: "Alice",
    summary: "",
    inbox_url: `${ORIGIN}/users/alice/inbox`,
    shared_inbox_url: null,
    followers_url: `${ORIGIN}/users/alice/followers`,
    following_url: `${ORIGIN}/users/alice/following`,
    outbox_url: null,
    liked_url: null,
    icon_url: null,
    image_url: null,
    fields: [],
    is_locked: 0,
    birthday: null,
    created_at: "2026-12-09T00:00:00.000Z",
    updated_at: "2026-12-09T00:00:00.000Z",
    ...overrides,
  } as ActorRecord;
}

function post(overrides: Partial<PostRecord> = {}): PostRecord {
  return {
    id: "post-1",
    actor_id: "actor-1",
    uri: `${ORIGIN}/users/alice/statuses/post-1`,
    url: null,
    type: "Note",
    content_html: "<p>hello</p>",
    content_source: "hello",
    summary: null,
    sensitive: 0,
    visibility: "public",
    language: null,
    published_at: "2026-12-09T00:00:00.000Z",
    edited_at: null,
    in_reply_to_id: null,
    in_reply_to_uri: null,
    renote_id: null,
    raw_json: null,
    is_local: 1,
    created_at: "2026-12-09T00:00:00.000Z",
    updated_at: "2026-12-09T00:00:00.000Z",
    deleted_at: null,
    ...overrides,
  } as PostRecord;
}

describe("postToNote", () => {
  it("sets inReplyTo for replies", () => {
    const replyUri = "https://remote.test/users/bob/statuses/1";
    const note = postToNote(
      post({ in_reply_to_uri: replyUri }),
      actor(),
      ORIGIN,
    );
    expect(note.replyTargetId?.href).toBe(replyUri);
  });

  it("omits inReplyTo for top-level posts", () => {
    const note = postToNote(post(), actor(), ORIGIN);
    expect(note.replyTargetId).toBeNull();
  });

  it("uses the post audience for the Note", () => {
    const note = postToNote(post({ visibility: "public" }), actor(), ORIGIN);
    expect(note.toIds.map((id) => id.href)).toContain(PUBLIC_COLLECTION_URI);
    expect(note.ccIds.map((id) => id.href)).toContain(
      `${ORIGIN}/users/alice/followers`,
    );
  });

  it("sets quote and quoteUrl for a quote post", () => {
    const quoteUri = "https://remote.test/users/bob/statuses/1";
    const note = postToNote(
      post({ renote_id: "quoted" }),
      actor(),
      ORIGIN,
      [],
      [],
      quoteUri,
    );
    expect(note.quoteId?.href).toBe(quoteUri);
    expect(note.quoteUrl?.href).toBe(quoteUri);
  });

  it("renders Mention and Hashtag tags", async () => {
    const note = postToNote(post(), actor(), ORIGIN, [
      {
        kind: "hashtag",
        name: "#fediverse",
        href: `${ORIGIN}/tags/fediverse`,
      },
      {
        kind: "mention",
        name: "@bob@remote.test",
        href: "https://remote.test/users/bob",
      },
    ]);

    const names: string[] = [];
    for await (const tag of note.getTags()) {
      names.push(tag.name?.toString() ?? "");
    }
    expect(names).toEqual(["#fediverse", "@bob@remote.test"]);
  });
});

describe("postToAnnounce", () => {
  it("mirrors the original post's audience", () => {
    const announce = postToAnnounce(
      post({ visibility: "public" }),
      actor(),
      ORIGIN,
      `${ORIGIN}/users/alice/activities/announce-1`,
    );

    expect(announce.id?.href).toBe(
      `${ORIGIN}/users/alice/activities/announce-1`,
    );
    expect(announce.objectId?.href).toBe(
      `${ORIGIN}/users/alice/statuses/post-1`,
    );
    expect(announce.toIds.map((id) => id.href)).toContain(
      PUBLIC_COLLECTION_URI,
    );
    expect(announce.ccIds.map((id) => id.href)).toContain(
      `${ORIGIN}/users/alice/followers`,
    );
  });

  it("uses followers as the audience for a followers-only post", () => {
    const audience = postAudience(
      post({ visibility: "followers" }),
      actor(),
      ORIGIN,
    );
    expect(audience.to.href).toBe(`${ORIGIN}/users/alice/followers`);
    expect(audience.cc).toBeUndefined();
  });
});

type InboxContext = Parameters<typeof handleCreate>[0];

function inboxContext(): InboxContext {
  return {
    data: { ...env },
    origin: TEST_ORIGIN,
    recipient: null,
    lookupObject: async () => null,
  } as unknown as InboxContext;
}

function createActivity(input: {
  actorUri: string;
  noteUri: string;
  content: string;
  summary?: string | null;
  attribution?: string | null;
  inReplyTo?: string;
  quote?: string;
  attachments?: Array<{
    url: string;
    mediaType: string;
    name: string;
    width?: number;
    height?: number;
  }>;
  emojis?: Array<{ name: string; url: string }>;
}): Create {
  const actor = new URL(input.actorUri);
  const note = new Note({
    id: new URL(input.noteUri),
    attribution:
      input.attribution === undefined
        ? actor
        : input.attribution === null
          ? null
          : new URL(input.attribution),
    content: input.content,
    summary: input.summary ?? null,
    replyTarget: input.inReplyTo == null ? null : new URL(input.inReplyTo),
    quote: input.quote == null ? null : new URL(input.quote),
    quoteUrl: input.quote == null ? null : new URL(input.quote),
    attachments: (input.attachments ?? []).map(
      (file) =>
        new Image({
          url: new URL(file.url),
          mediaType: file.mediaType,
          name: file.name,
          width: file.width ?? null,
          height: file.height ?? null,
        }),
    ),
    tags: (input.emojis ?? []).map(
      (emoji) =>
        new Emoji({
          name: `:${emoji.name}:`,
          icon: new Image({ url: new URL(emoji.url) }),
        }),
    ),
  });
  return new Create({
    id: new URL(`${input.actorUri}/activities/${crypto.randomUUID()}`),
    actor,
    object: note,
    to: PUBLIC_COLLECTION,
  });
}

async function seedRemote(
  username: string,
  domain = "remote.test",
): Promise<ActorRecord> {
  const now = new Date().toISOString();
  return await upsertRemoteActor(env.DB, {
    id: ulid(),
    preferred_username: username,
    domain,
    uri: `https://${domain}/users/${username}`,
    inbox_url: `https://${domain}/users/${username}/inbox`,
    followers_url: `https://${domain}/users/${username}/followers`,
    created_at: now,
    updated_at: now,
  });
}

async function seedPost(
  actor: ActorRecord,
  uri: string,
  content: string,
): Promise<PostRecord> {
  const now = new Date().toISOString();
  return await insertPost(env.DB, {
    id: ulid(),
    actor_id: actor.id,
    uri,
    url: uri,
    type: "Note",
    content_html: content,
    content_source: null,
    summary: null,
    sensitive: 0,
    visibility: "public",
    language: null,
    published_at: now,
    in_reply_to_uri: null,
    renote_id: null,
    raw_json: null,
    is_local: 0,
    created_at: now,
    updated_at: now,
  });
}

describe("handleCreate ownership checks", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });
  it("does not replace a post owned by another actor", async () => {
    const alice = await seedRemote("alice");
    const bob = await seedRemote("bob");
    const uri = "https://remote.test/users/alice/statuses/1";
    await seedPost(alice, uri, "<p>original</p>");

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: bob.uri!,
        noteUri: uri,
        content: "hacked",
      }),
    );

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.content_html).toBe("<p>original</p>");
    expect(stored?.actor_id).toBe(alice.id);
  });

  it("treats a duplicate Create as insert-only", async () => {
    const alice = await seedRemote("alice");
    const uri = "https://remote.test/users/alice/statuses/1";
    await seedPost(alice, uri, "<p>original</p>");

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: alice.uri!,
        noteUri: uri,
        content: "edited",
      }),
    );

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.content_html).toBe("<p>original</p>");
  });

  it("rejects an object whose host differs from the actor", async () => {
    const uri = "https://remote.test/users/alice/statuses/new";
    const activity = createActivity({
      actorUri: "https://evil.test/users/alice",
      noteUri: uri,
      content: "spoofed",
    });

    await handleCreate(inboxContext(), activity);

    expect(await findPostByUri(env.DB, uri)).toBeNull();
    expect(
      await findActorByUri(env.DB, "https://evil.test/users/alice"),
    ).toBeNull();
  });

  it("rejects an attribution that differs from the sender", async () => {
    const alice = await seedRemote("alice");
    const bob = await seedRemote("bob");
    const uri = "https://remote.test/users/alice/statuses/new";
    const activity = createActivity({
      actorUri: bob.uri!,
      noteUri: uri,
      attribution: alice.uri!,
      content: "spoofed",
    });

    await handleCreate(inboxContext(), activity);

    expect(await findPostByUri(env.DB, uri)).toBeNull();
  });

  it("stores a valid new note", async () => {
    const alice = await seedRemote("alice");
    const uri = "https://remote.test/users/alice/statuses/new";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: alice.uri!,
        noteUri: uri,
        content: "hello",
      }),
    );

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.content_html).toBe("hello");
    expect(stored?.actor_id).toBe(alice.id);
  });

  it("sanitizes remote note HTML and summary on ingest", async () => {
    const alice = await seedRemote("alice");
    const uri = "https://remote.test/users/alice/statuses/xss";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: alice.uri!,
        noteUri: uri,
        content:
          '<p>hello</p><script>alert(1)</script><img src="https://cdn.test/a.png" onerror="alert(2)">',
        summary: "<p>cw</p><script>alert(3)</script>",
      }),
    );

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.content_html).toBe(
      '<p>hello</p><img src="https://cdn.test/a.png">',
    );
    expect(stored?.summary).toBe("<p>cw</p>");
  });

  it("sanitizes legacy remote HTML at the API boundary", async () => {
    const alice = await seedRemote("alice");
    const uri = "https://remote.test/users/alice/statuses/legacy-xss";
    const now = new Date().toISOString();
    const stored = await insertPost(env.DB, {
      id: ulid(),
      actor_id: alice.id,
      uri,
      url: uri,
      type: "Note",
      content_html:
        '<p>legacy</p><script>alert(1)</script><img src="x" onerror="alert(2)">',
      content_source: null,
      summary: "<p>cw</p>",
      sensitive: 0,
      visibility: "public",
      language: null,
      published_at: now,
      in_reply_to_uri: null,
      renote_id: null,
      raw_json: null,
      is_local: 0,
      created_at: now,
      updated_at: now,
    });

    const view = await loadPostView(env.DB, stored, ANONYMOUS);
    if (view == null) throw new Error("expected a post view");
    const status = presentStatus(view, TEST_ORIGIN);
    expect(status.content).toBe("<p>legacy</p>");
    expect(JSON.stringify(status)).not.toContain("alert(2)");
    expect(presentNote(view).text).not.toContain("<script");
  });

  it("rejects a remote quote that would widen a non-public local post", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const secret = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "followers-only secret",
      visibility: "followers",
    });
    if (!secret.ok) throw new Error("failed to create local post");
    const mallory = await seedRemote("mallory");
    const uri = "https://remote.test/users/mallory/statuses/quote";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: mallory.uri!,
        noteUri: uri,
        content: "look at this",
        quote: secret.post.uri,
      }),
    );

    expect(await findPostByUri(env.DB, uri)).toBeNull();
  });

  it("stores a remote quote of a public local post", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const target = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "public target",
    });
    if (!target.ok) throw new Error("failed to create local post");
    const mallory = await seedRemote("mallory");
    const uri = "https://remote.test/users/mallory/statuses/quote";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: mallory.uri!,
        noteUri: uri,
        content: "public quote",
        quote: target.post.uri,
      }),
    );

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.renote_id).toBe(target.post.id);
  });

  it("hides a non-public renote target from viewers who cannot see it", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const aliceActor = await seedLocalActor(env.DB, alice);
    const secret = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "followers-only secret",
      visibility: "followers",
    });
    if (!secret.ok) throw new Error("failed to create local post");
    const quoter = await seedRemote("quoter");
    const now = new Date().toISOString();
    const quoteUri = "https://remote.test/users/quoter/statuses/quote";
    const quotePost = await insertPost(env.DB, {
      id: ulid(),
      actor_id: quoter.id,
      uri: quoteUri,
      url: quoteUri,
      type: "Note",
      content_html: "<p>quote</p>",
      content_source: null,
      summary: null,
      sensitive: 0,
      visibility: "public",
      language: null,
      published_at: now,
      in_reply_to_uri: null,
      renote_id: secret.post.id,
      raw_json: null,
      is_local: 0,
      created_at: now,
      updated_at: now,
    });

    const anonymousView = await loadPostView(env.DB, quotePost, ANONYMOUS);
    expect(anonymousView?.renote).toBeNull();

    const ownerView = await loadPostView(env.DB, quotePost, {
      userId: alice.id,
      actorId: aliceActor.id,
    });
    expect(ownerView?.renote?.post.id).toBe(secret.post.id);
  });
});

describe("ActivityPub object visibility", () => {
  let alice: UserRecord;

  // Warming the federation outside the per-test timeout keeps the first
  // request from paying for the vocabulary import and D1/Queue wiring.
  beforeAll(async () => {
    const { buildFullFederation } = await import("../../src/ap/federation.ts");
    await buildFullFederation(env);
  }, 120_000);

  beforeEach(async () => {
    await resetDb(env.DB);
    alice = await seedUser(env.DB, { username: "alice", displayName: "Alice" });
    await seedLocalActor(env.DB, alice);
  });

  async function fetchObject(path: string): Promise<Response> {
    return await app.request(
      `${TEST_ORIGIN}${path}`,
      { headers: { accept: "application/activity+json" } },
      env,
    );
  }

  it("serves public notes without a signature", async () => {
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "public hello",
      visibility: "public",
    });
    if (!created.ok) throw new Error("failed to seed post");

    const response = await fetchObject(
      `/users/alice/statuses/${created.post.id}`,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as { id?: string };
    expect(body.id).toBe(created.post.uri);
  }, 30_000);

  it("does not expose followers-only notes to unsigned requests", async () => {
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "followers secret",
      visibility: "followers",
    });
    if (!created.ok) throw new Error("failed to seed post");

    const response = await fetchObject(
      `/users/alice/statuses/${created.post.id}`,
    );
    const text = await response.text();

    expect(response.status).not.toBe(200);
    expect(text).not.toContain("followers secret");
  }, 30_000);

  it("does not expose direct notes to unsigned requests", async () => {
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "direct secret",
      visibility: "direct",
    });
    if (!created.ok) throw new Error("failed to seed post");

    const response = await fetchObject(
      `/users/alice/statuses/${created.post.id}`,
    );
    const text = await response.text();

    expect(response.status).not.toBe(200);
    expect(text).not.toContain("direct secret");
  }, 30_000);
});

describe("remote resolution", () => {
  const actorUri = "https://remote.test/users/bob";
  const noteUri = "https://remote.test/users/bob/statuses/1";

  function person(): Person {
    return new Person({
      id: new URL(actorUri),
      preferredUsername: "bob",
      name: "Bob",
      inbox: new URL(`${actorUri}/inbox`),
      followers: new URL(`${actorUri}/followers`),
    });
  }

  function note(): Note {
    return new Note({
      id: new URL(noteUri),
      attribution: new URL(actorUri),
      content: "hello from remote",
      to: PUBLIC_COLLECTION,
      published: Temporal.Instant.from("2026-12-09T00:00:00.000Z"),
    });
  }

  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("persists a remote actor looked up by URI", async () => {
    const result = await resolveRemote(env, TEST_ORIGIN, actorUri, {
      lookup: async (identifier) => (identifier === actorUri ? person() : null),
    });

    expect(result?.type).toBe("actor");
    const stored = await findActorByUri(env.DB, actorUri);
    expect(stored?.preferred_username).toBe("bob");
    expect(stored?.domain).toBe("remote.test");
  });

  it("sanitizes a remote actor summary", async () => {
    const result = await resolveRemote(env, TEST_ORIGIN, actorUri, {
      lookup: async (identifier) =>
        identifier === actorUri
          ? new Person({
              id: new URL(actorUri),
              preferredUsername: "bob",
              summary: "<p>bio</p><script>alert(1)</script>",
              inbox: new URL(`${actorUri}/inbox`),
              followers: new URL(`${actorUri}/followers`),
            })
          : null,
    });
    expect(result?.type).toBe("actor");
    const stored = await findActorByUri(env.DB, actorUri);
    expect(stored?.summary).toBe("<p>bio</p>");
  });

  it("resolves an account through WebFinger and persists it", async () => {
    const result = await resolveRemoteActorByAcct(
      env,
      TEST_ORIGIN,
      "bob",
      "remote.test",
      {
        lookup: async (identifier) =>
          identifier === "acct:bob@remote.test" ? person() : null,
      },
    );

    expect(result?.uri).toBe(actorUri);
    expect(await findActorByUri(env.DB, actorUri)).not.toBeNull();
  });

  it("stores custom emoji advertised by a remote actor", async () => {
    const actorWithEmoji = new Person({
      id: new URL(actorUri),
      preferredUsername: "bob",
      inbox: new URL(`${actorUri}/inbox`),
      followers: new URL(`${actorUri}/followers`),
      tags: [
        new Emoji({
          name: ":party:",
          icon: new Image({
            url: new URL("https://cdn.remote.test/party.png"),
          }),
        }),
      ],
    });

    await resolveRemote(env, TEST_ORIGIN, actorUri, {
      lookup: async () => actorWithEmoji,
    });

    const actor = await findActorByUri(env.DB, actorUri);
    if (actor == null) throw new Error("missing actor");
    expect(await loadActorEmojis(env.DB, actor)).toEqual({
      party: "https://cdn.remote.test/party.png",
    });
  });

  it("persists a remote note and its author", async () => {
    const result = await resolveRemote(env, TEST_ORIGIN, noteUri, {
      lookup: async (identifier) => {
        if (identifier === noteUri) return note();
        if (identifier === actorUri) return person();
        return null;
      },
    });

    expect(result?.type).toBe("note");
    const stored = await findPostByUri(env.DB, noteUri);
    expect(stored?.content_html).toBe("hello from remote");
    expect(stored?.visibility).toBe("public");
    expect(await findActorByUri(env.DB, actorUri)).not.toBeNull();
  });

  it("rejects a note attributed to another host", async () => {
    const spoofed = new Note({
      id: new URL(noteUri),
      attribution: new URL("https://evil.test/users/bob"),
      content: "spoofed",
      to: PUBLIC_COLLECTION,
    });

    const result = await resolveRemote(env, TEST_ORIGIN, noteUri, {
      lookup: async () => spoofed,
    });

    expect(result).toBeNull();
    expect(await findPostByUri(env.DB, noteUri)).toBeNull();
  });

  it("rejects non-HTTP and private targets before fetching", () => {
    expect(isResolvableIdentifier("file:///etc/passwd")).toBe(false);
    expect(isResolvableIdentifier("http://127.0.0.1/users/a")).toBe(false);
    expect(isResolvableIdentifier("acct:alice@localhost")).toBe(false);
    expect(isResolvableIdentifier("acct:alice@remote.test")).toBe(true);
    expect(isResolvableIdentifier("https://remote.test/users/alice")).toBe(
      true,
    );
  });
});

describe("inbound notifications", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("notifies a local user mentioned by a remote note", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const bob = await seedRemote("bob");
    const uri = "https://remote.test/users/bob/statuses/mention";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: bob.uri!,
        noteUri: uri,
        content: "<p>hello @alice</p>",
      }),
    );

    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 10,
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.type).toBe("mention");
    expect(notifications[0]?.post_id).toBe(
      (await findPostByUri(env.DB, uri))?.id,
    );
  });

  it("notifies a reply once even when the parent author is mentioned", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const parent = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "parent",
    });
    if (!parent.ok) throw new Error("failed to seed parent");
    const bob = await seedRemote("bob");
    const uri = "https://remote.test/users/bob/statuses/reply";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: bob.uri!,
        noteUri: uri,
        content: "<p>@alice replying</p>",
        inReplyTo: parent.post.uri,
      }),
    );

    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 10,
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.type).toBe("reply");
  });

  it("does not notify a remote-only mention", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const bob = await seedRemote("bob");
    const uri = "https://remote.test/users/bob/statuses/remote-mention";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: bob.uri!,
        noteUri: uri,
        content: "<p>@carol@remote.test hello</p>",
      }),
    );

    expect(
      await listNotifications(env.DB, alice.id, { limit: 10 }),
    ).toHaveLength(0);
  });
});

describe("buildNoteTags", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("builds local and known-remote mention tags plus hashtags", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const aliceActor = await seedLocalActor(env.DB, alice);
    const bob = await seedRemote("bob");

    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "hi @alice @bob@remote.test #fediverse",
    });
    if (!created.ok) throw new Error("failed to seed post");

    const tags = await buildNoteTags(env, created.post, TEST_ORIGIN);
    const byName = new Map(tags.map((tag) => [tag.name, tag.href]));

    expect(byName.get("#fediverse")).toBe(`${TEST_ORIGIN}/tags/fediverse`);
    expect(byName.get("@alice")).toBe(aliceActor.uri);
    expect(byName.get("@bob@remote.test")).toBe(bob.uri);
  });

  it("resolves an unknown remote mention through the resolver", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "hi @nobody@unknown.test",
    });
    if (!created.ok) throw new Error("failed to seed post");

    const resolved = await upsertRemoteActor(env.DB, {
      id: ulid(),
      preferred_username: "nobody",
      domain: "unknown.test",
      uri: "https://unknown.test/users/nobody",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const tags = await buildNoteTags(env, created.post, TEST_ORIGIN, {
      resolveMention: async (username, host) =>
        username === "nobody" && host === "unknown.test" ? resolved : null,
    });

    expect(tags).toContainEqual({
      kind: "mention",
      name: "@nobody@unknown.test",
      href: "https://unknown.test/users/nobody",
    });
  });

  it("adds federatable custom emoji tags", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const createdAt = new Date().toISOString();
    await insertFile(env.DB, {
      id: "emoji-file",
      userId: alice.id,
      name: "blobcat.png",
      type: "image/png",
      size: 1,
      key: "emoji/blobcat.png",
      url: "https://cdn.test/blobcat.png",
      isSensitive: false,
      createdAt,
    });
    await upsertCustomEmoji(env.DB, {
      name: "blobcat",
      fileId: "emoji-file",
      aliases: [],
      createdAt,
    });

    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "hello :blobcat:",
    });
    if (!created.ok) throw new Error("failed to seed post");

    expect(await buildNoteTags(env, created.post, TEST_ORIGIN)).toContainEqual({
      kind: "emoji",
      name: ":blobcat:",
      href: "https://cdn.test/blobcat.png",
      iconUrl: "https://cdn.test/blobcat.png",
    });
  });
});

describe("emoji reactions", () => {
  const remoteAuthor = "https://remote.test/users/bob";

  beforeEach(async () => {
    await resetDb(env.DB);
  });
  const reactUri = `${ORIGIN}/users/alice/activities/react-1`;

  it("builds EmojiReact and Undo activities", () => {
    const target = post();
    const react = emojiReactActivity(
      actor(),
      target,
      "👍",
      reactUri,
      ORIGIN,
      new URL(remoteAuthor),
    );

    expect(react.id?.href).toBe(reactUri);
    expect(react.objectId?.href).toBe(target.uri);
    expect(react.content?.toString()).toBe("👍");
    expect(react.toIds.map((id) => id.href)).toContain(remoteAuthor);

    const undo = undoEmojiReactActivity(
      actor(),
      target,
      "👍",
      reactUri,
      `${ORIGIN}/users/alice/activities/undo-1`,
      ORIGIN,
      new URL(remoteAuthor),
    );
    expect(undo.objectId?.href).toBe(reactUri);
  });

  it("stores the activity URI on the reaction row", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const aliceActor = await seedLocalActor(env.DB, alice);
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "react to me",
    });
    if (!created.ok) throw new Error("failed to seed post");

    await setReaction(env.DB, {
      id: "reaction-1",
      postId: created.post.id,
      actorId: aliceActor.id,
      reaction: "👍",
      uri: reactUri,
      createdAt: new Date().toISOString(),
    });

    expect(
      (await findReaction(env.DB, created.post.id, aliceActor.id))?.uri,
    ).toBe(reactUri);
  });

  it("stores a Like with content as a reaction and removes it on Undo Like", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "react to me",
    });
    if (!created.ok) throw new Error("failed to seed post");
    const bob = await seedRemote("bob");

    const like = new Like({
      id: new URL("https://remote.test/likes/1"),
      actor: new URL(bob.uri!),
      object: new URL(created.post.uri),
      content: "🎉",
    });
    await handleLike(inboxContext(), like);

    const reaction = await findReaction(env.DB, created.post.id, bob.id);
    expect(reaction?.reaction).toBe("🎉");
    expect(reaction?.uri).toBe(like.id?.href);
    expect(await findFavourite(env.DB, bob.id, created.post.id)).toBeNull();

    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 20,
    });
    const reactions = notifications.filter((item) => item.type === "reaction");
    expect(reactions).toHaveLength(1);
    expect(reactions[0]?.reaction).toBe("🎉");
    expect(
      notifications.find((item) => item.type === "favourite"),
    ).toBeUndefined();

    await handleUndo(
      inboxContext(),
      new Undo({
        id: new URL("https://remote.test/likes/1/undo"),
        actor: new URL(bob.uri!),
        object: like,
      }),
    );
    expect(await findReaction(env.DB, created.post.id, bob.id)).toBeNull();
  });

  it("stores a plain Like as the upstream fallback ❤ reaction", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "react with a plain Like",
    });
    if (!created.ok) throw new Error("failed to seed post");
    const bob = await seedRemote("bob");

    await handleLike(
      inboxContext(),
      new Like({
        id: new URL("https://remote.test/likes/plain"),
        actor: new URL(bob.uri!),
        object: new URL(created.post.uri),
      }),
    );
    const reaction = await findReaction(env.DB, created.post.id, bob.id);
    expect(reaction?.reaction).toBe("\u2764");
    expect(await findFavourite(env.DB, bob.id, created.post.id)).toBeNull();
    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 20,
    });
    expect(
      notifications.find((item) => item.type === "reaction")?.reaction,
    ).toBe("\u2764");
  });

  it("stores a custom emoji advertised by an inbound Like reaction", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "react with custom emoji",
    });
    if (!created.ok) throw new Error("failed to seed post");
    const bob = await seedRemote("bob");

    await handleLike(
      inboxContext(),
      new Like({
        id: new URL("https://remote.test/likes/custom"),
        actor: new URL(bob.uri!),
        object: new URL(created.post.uri),
        content: ":party:",
        tags: [
          new Emoji({
            name: ":party:",
            icon: new Image({
              url: new URL("https://cdn.remote.test/party.png"),
            }),
          }),
        ],
      }),
    );

    expect(
      (await findReaction(env.DB, created.post.id, bob.id))?.reaction,
    ).toBe(":party@remote.test:");
    const emojis = await listRemoteEmojiUrls(env.DB, ["remote.test"]);
    expect(emojis.get("remote.test")?.get("party")).toBe(
      "https://cdn.remote.test/party.png",
    );
    const view = await loadPostView(env.DB, created.post, ANONYMOUS);
    if (view == null) throw new Error("missing view");
    expect(view.reactionEmojis?.["party@remote.test"]).toBe(
      "https://cdn.remote.test/party.png",
    );
  });
});

describe("attachments", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("builds Image attachments and renders them on the Note", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const aliceActor = await seedLocalActor(env.DB, alice);
    await insertFile(env.DB, {
      id: "image-file",
      userId: alice.id,
      name: "photo.jpg",
      type: "image/jpeg",
      size: 10,
      key: "media/photo.jpg",
      url: "/media/photo.jpg",
      width: 640,
      height: 480,
      isSensitive: false,
      caption: "a photo caption",
      createdAt: new Date().toISOString(),
    });

    const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "with photo",
      fileIds: ["image-file"],
    });
    if (!created.ok) throw new Error("failed to seed post");

    const attachments = await buildNoteAttachments(
      env.DB,
      created.post.id,
      TEST_ORIGIN,
    );
    expect(attachments).toEqual([
      {
        url: `${TEST_ORIGIN}/media/photo.jpg`,
        mediaType: "image/jpeg",
        name: "a photo caption",
        width: 640,
        height: 480,
        isSensitive: false,
      },
    ]);

    const view = await loadPostView(env.DB, created.post, ANONYMOUS);
    if (view == null) throw new Error("missing view");
    const misskey = presentNote(view);
    expect(misskey.files?.[0]).toMatchObject({
      name: "photo.jpg",
      comment: "a photo caption",
      size: 10,
    });
    const mastodon = presentStatus(view, TEST_ORIGIN);
    const media = mastodon.media_attachments as Array<{
      description: string | null;
    }>;
    expect(media[0]?.description).toBe("a photo caption");

    const note = postToNote(
      created.post,
      aliceActor,
      TEST_ORIGIN,
      [],
      attachments,
    );
    const rendered = [];
    for await (const attachment of note.getAttachments()) {
      const link = attachment as {
        name?: { toString(): string };
        urlId?: URL;
        url?: URL;
        href?: URL;
      };
      rendered.push({
        name: link.name?.toString(),
        url: link.urlId?.href ?? link.url?.href ?? link.href?.href,
      });
    }
    expect(rendered).toEqual([
      { name: "a photo caption", url: `${TEST_ORIGIN}/media/photo.jpg` },
    ]);
  });
});

describe("inbound quotes", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("stores the quoted post and notifies its author", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const quoted = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "quote me",
    });
    if (!quoted.ok) throw new Error("failed to seed quoted post");

    const bob = await seedRemote("bob");
    const uri = "https://remote.test/users/bob/statuses/quote";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: bob.uri!,
        noteUri: uri,
        content: "<p>quoting</p>",
        quote: quoted.post.uri,
      }),
    );

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.renote_id).toBe(quoted.post.id);

    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 10,
    });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.type).toBe("quote");
  });
});

describe("inbound attachments and emoji", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("stores remote attachments and custom emoji on the note", async () => {
    const bob = await seedRemote("bob");
    const uri = "https://remote.test/users/bob/statuses/media";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: bob.uri!,
        noteUri: uri,
        content: "<p>hi :party:</p>",
        attachments: [
          {
            url: "https://cdn.remote.test/pic.png",
            mediaType: "image/png",
            name: "remote alt text",
            width: 320,
            height: 240,
          },
        ],
        emojis: [{ name: "party", url: "https://cdn.remote.test/party.png" }],
      }),
    );

    const stored = await findPostByUri(env.DB, uri);
    if (stored == null) throw new Error("missing post");

    const attachments = await listPostAttachments(env.DB, [stored.id]);
    expect(attachments.get(stored.id)?.[0]?.url).toBe(
      "https://cdn.remote.test/pic.png",
    );

    const emojis = await listRemoteEmojiUrls(env.DB, ["remote.test"]);
    expect(emojis.get("remote.test")?.get("party")).toBe(
      "https://cdn.remote.test/party.png",
    );

    const view = await loadPostView(env.DB, stored, ANONYMOUS);
    if (view == null) throw new Error("missing view");
    expect(view.files[0]?.url).toBe("https://cdn.remote.test/pic.png");
    expect(view.files[0]?.name).toBe("pic.png");
    expect(view.files[0]?.comment).toBe("remote alt text");
    expect(view.files[0]?.size).toBe(0);
    expect(view.emojis?.["party"]).toBe("https://cdn.remote.test/party.png");

    const misskey = presentNote(view);
    expect(misskey.files?.[0]?.url).toBe("https://cdn.remote.test/pic.png");
    expect(misskey.files?.[0]).toMatchObject({
      name: "pic.png",
      comment: "remote alt text",
      size: 0,
    });
    expect(misskey.emojis).toEqual({
      party: "https://cdn.remote.test/party.png",
    });

    const mastodon = presentStatus(view, TEST_ORIGIN);
    const media = mastodon.media_attachments as Array<{
      url: string;
      description: string | null;
    }>;
    expect(media[0]?.url).toBe("https://cdn.remote.test/pic.png");
    expect(media[0]?.description).toBe("remote alt text");
    const statusEmojis = mastodon.emojis as Array<{ shortcode: string }>;
    expect(statusEmojis[0]?.shortcode).toBe("party");
  });

  it("stores a custom emoji advertised by an inbound reaction", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const post = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "react",
    });
    if (!post.ok) throw new Error("failed to seed post");
    const bob = await seedRemote("bob");

    const reaction = new EmojiReact({
      id: new URL("https://remote.test/activities/react-1"),
      actor: new URL(bob.uri!),
      object: new URL(post.post.uri),
      content: ":party:",
      tags: [
        new Emoji({
          name: ":party:",
          icon: new Image({
            url: new URL("https://cdn.remote.test/party.png"),
          }),
        }),
      ],
    });

    await handleEmojiReact(inboxContext(), reaction);

    const emojis = await listRemoteEmojiUrls(env.DB, ["remote.test"]);
    expect(emojis.get("remote.test")?.get("party")).toBe(
      "https://cdn.remote.test/party.png",
    );

    const view = await loadPostView(env.DB, post.post, ANONYMOUS);
    if (view == null) throw new Error("missing view");
    expect(view.reactionEmojis?.["party@remote.test"]).toBe(
      "https://cdn.remote.test/party.png",
    );
  });
});

describe("ActivityPub polls", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("serializes a poll as a Question", async () => {
    const question = postToObject(
      post({
        poll: {
          choices: ["one", "two"],
          multiple: false,
          expiresAt: Date.parse("2027-01-01T00:00:00.000Z"),
        },
      }),
      actor(),
      ORIGIN,
    );
    expect(question).toBeInstanceOf(Question);
    if (!(question instanceof Question)) throw new Error("not a Question");
    const choices: string[] = [];
    for await (const choice of question.getExclusiveOptions()) {
      choices.push(choice.name?.toString() ?? "");
    }
    expect(choices).toEqual(["one", "two"]);
    expect(question.endTime?.toString()).toBe("2027-01-01T00:00:00Z");
  });

  it("stores an inbound Question with its poll", async () => {
    const alice = await seedRemote("alice");
    const uri = "https://remote.test/users/alice/statuses/question";
    const actorUrl = new URL(alice.uri!);
    const question = new Question({
      id: new URL(uri),
      attribution: actorUrl,
      content: "poll",
      exclusiveOptions: [new Note({ name: "one" }), new Note({ name: "two" })],
      endTime: Temporal.Instant.from("2027-01-01T00:00:00.000Z"),
    });
    const create = new Create({
      id: new URL(`${alice.uri}/activities/create-question`),
      actor: actorUrl,
      object: question,
    });

    await handleCreate(inboxContext(), create);

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.type).toBe("Question");
    expect(stored?.poll).toEqual({
      choices: ["one", "two"],
      multiple: false,
      expiresAt: Date.parse("2027-01-01T00:00:00.000Z"),
    });
  });
});

describe("Accept{Follow} reconciliation", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("matches the embedded Follow when the activity URI differs", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const local = await seedLocalActor(env.DB, alice);
    const remote = await seedRemote("oumi", "misskey.io");
    const storedUri = `${TEST_ORIGIN}/users/alice/activities/stored`;
    const sentUri = `${TEST_ORIGIN}/users/alice/activities/sent`;
    await upsertFollow(env.DB, {
      id: ulid(),
      follower_id: local.id,
      followee_id: remote.id,
      state: "pending",
      uri: storedUri,
      created_at: new Date().toISOString(),
    });

    await handleAccept(
      inboxContext(),
      new Accept({
        id: new URL("https://misskey.io/accepts/1"),
        actor: new URL(remote.uri!),
        object: new Follow({
          id: new URL(sentUri),
          actor: new URL(local.uri!),
          object: new URL(remote.uri!),
        }),
      }),
    );

    const row = await findFollowBetween(env.DB, local.id, remote.id);
    expect(row?.state).toBe("accepted");
    expect(row?.uri).toBe(sentUri);
  });

  it("notifies the local follower once when the remote Accept arrives", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const local = await seedLocalActor(env.DB, alice);
    const remote = await seedRemote("oumi", "misskey.io");
    const followUri = `${TEST_ORIGIN}/users/alice/activities/follow-1`;
    await upsertFollow(env.DB, {
      id: ulid(),
      follower_id: local.id,
      followee_id: remote.id,
      state: "pending",
      uri: followUri,
      created_at: new Date().toISOString(),
    });

    const accept = new Accept({
      id: new URL("https://misskey.io/accepts/2"),
      actor: new URL(remote.uri!),
      object: new URL(followUri),
    });
    await handleAccept(inboxContext(), accept);
    await handleAccept(inboxContext(), accept);

    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 20,
    });
    const accepted = notifications.filter(
      (item) => item.type === "followRequestAccepted",
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.actor_id).toBe(remote.id);
  });
});

describe("inbound replies", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("links an inbound reply to its local parent note", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, alice);
    const parent = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "parent note",
    });
    if (!parent.ok) throw new Error("failed to seed post");
    const bob = await seedRemote("bob");
    const replyUri = "https://remote.test/notes/reply-1";

    await handleCreate(
      inboxContext(),
      createActivity({
        actorUri: bob.uri!,
        noteUri: replyUri,
        content: "reply from remote",
        inReplyTo: parent.post.uri,
      }),
    );

    const stored = await findPostByUri(env.DB, replyUri);
    expect(stored?.in_reply_to_id).toBe(parent.post.id);
    expect(stored?.in_reply_to_uri).toBe(parent.post.uri);

    const view = await loadPostView(env.DB, stored!, ANONYMOUS);
    if (view == null) throw new Error("missing view");
    expect(presentNote(view).replyId).toBe(parent.post.id);

    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 20,
    });
    expect(notifications.map((item) => item.type)).toContain("reply");
  });
});

describe("follow notifications", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("notifies the local user when a remote account follows them", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const local = await seedLocalActor(env.DB, alice);
    const remote = await seedRemote("bob");

    await handleFollow(
      inboxContext(),
      new Follow({
        id: new URL("https://remote.test/follows/1"),
        actor: new URL(remote.uri!),
        object: new URL(local.uri!),
      }),
    );

    const row = await findFollowBetween(env.DB, remote.id, local.id);
    expect(row?.state).toBe("accepted");

    const notifications = await listNotifications(env.DB, alice.id, {
      limit: 20,
    });
    const follows = notifications.filter((item) => item.type === "follow");
    expect(follows).toHaveLength(1);
    expect(follows[0]?.actor_id).toBe(remote.id);
  });
});

describe("federation delivery references", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("records direct audience recipients even without a Mention tag", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const aliceActor = await seedLocalActor(env.DB, alice);
    const bob = await seedRemote("bob");
    const uri = "https://remote.test/notes/direct-without-tag";
    const note = new Note({
      id: new URL(uri),
      attribution: new URL(bob.uri!),
      content: "addressed directly",
      to: new URL(aliceActor.uri!),
    });
    const create = new Create({
      id: new URL("https://remote.test/activities/direct-without-tag"),
      actor: new URL(bob.uri!),
      object: note,
      to: new URL(aliceActor.uri!),
    });

    await handleCreate(inboxContext(), create);

    const stored = await findPostByUri(env.DB, uri);
    expect(stored?.visibility).toBe("direct");
    expect(stored?.visible_actor_ids).toContain(aliceActor.id);
  });

  it("fetches and stores an uncached Announce target", async () => {
    const bob = await seedRemote("bob");
    const targetUri = "https://remote.test/users/bob/statuses/uncached-target";
    const target = new Note({
      id: new URL(targetUri),
      attribution: new URL(bob.uri!),
      content: "uncached target",
      to: PUBLIC_COLLECTION,
    });
    const announce = new Announce({
      id: new URL("https://remote.test/activities/announce-uncached"),
      actor: new URL(bob.uri!),
      object: new URL(targetUri),
      to: PUBLIC_COLLECTION,
    });
    const ctx = {
      ...inboxContext(),
      lookupObject: async (identifier: string) =>
        identifier === targetUri ? target : null,
    } as unknown as InboxContext;

    await handleAnnounce(ctx, announce);

    const stored = await findPostByUri(env.DB, targetUri);
    expect(stored?.content_html).toBe("uncached target");
    if (stored == null) throw new Error("missing fetched target");
    expect(await findAnnounce(env.DB, bob.id, stored.id)).not.toBeNull();
  });

  it("fetches and links an uncached quote target", async () => {
    const bob = await seedRemote("bob");
    const targetUri = "https://remote.test/users/bob/statuses/uncached-quote";
    const target = new Note({
      id: new URL(targetUri),
      attribution: new URL(bob.uri!),
      content: "uncached quote target",
      to: PUBLIC_COLLECTION,
    });
    const quoteUri = "https://remote.test/notes/quote-uncached";
    const ctx = {
      ...inboxContext(),
      lookupObject: async (identifier: string) =>
        identifier === targetUri ? target : null,
    } as unknown as InboxContext;

    await handleCreate(
      ctx,
      createActivity({
        actorUri: bob.uri!,
        noteUri: quoteUri,
        content: "<p>quoting uncached</p>",
        quote: targetUri,
      }),
    );

    const targetPost = await findPostByUri(env.DB, targetUri);
    const quotePost = await findPostByUri(env.DB, quoteUri);
    expect(targetPost).not.toBeNull();
    expect(quotePost?.renote_id).toBe(targetPost?.id);
  });

  it("updates the cached remote profile and embedded images from Update(Person)", async () => {
    const bob = await seedRemote("bob");
    const actorUri = bob.uri!;
    const person = new Person({
      id: new URL(actorUri),
      preferredUsername: "bob",
      name: "Bob Renamed",
      summary: "<p>new bio</p><script>alert(1)</script>",
      inbox: new URL(`${actorUri}/inbox`),
      followers: new URL(`${actorUri}/followers`),
      icon: new Image({
        url: new URL("https://cdn.remote.test/avatar.png"),
      }),
      image: new Image({
        url: new URL("https://cdn.remote.test/banner.png"),
      }),
      attachments: [
        new PropertyValue({
          name: "Website",
          value: "https://bob.remote.test",
        }),
      ],
      manuallyApprovesFollowers: true,
      discoverable: false,
    });
    const update = new Update({
      id: new URL("https://remote.test/activities/update-bob"),
      actor: new URL(actorUri),
      object: person,
      to: PUBLIC_COLLECTION,
    });

    await handleUpdate(inboxContext(), update);

    const stored = await findActorByUri(env.DB, actorUri);
    expect(stored?.id).toBe(bob.id);
    expect(stored?.name).toBe("Bob Renamed");
    expect(stored?.summary).toBe("<p>new bio</p>");
    expect(stored?.icon_url).toBe("https://cdn.remote.test/avatar.png");
    expect(stored?.image_url).toBe("https://cdn.remote.test/banner.png");
    expect(stored?.fields).toEqual([
      { name: "Website", value: "https://bob.remote.test" },
    ]);
    expect(stored?.is_locked).toBe(1);
  });
});

describe("outbound federation builder", () => {
  it("builds independently and reuses the instance per D1 binding", async () => {
    const { buildOutboundFederation } = await import(
      "../../src/ap/federation-outbound.ts"
    );
    const first = await buildOutboundFederation(env);
    const second = await buildOutboundFederation(env);
    expect(second).toBe(first);
    expect(typeof first.processQueuedTask).toBe("function");
  });
});
