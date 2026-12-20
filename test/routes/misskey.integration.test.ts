import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { app } from "../../src/app.ts";
import { insertFile } from "../../src/db/tables/files.ts";
import { upsertRemoteActor } from "../../src/db/tables/actors.ts";
import { upsertInstanceMetadata } from "../../src/db/tables/instances.ts";
import { upsertFollow } from "../../src/db/tables/follows.ts";
import { createNotification } from "../../src/domain/notifications.ts";
import type { UserRecord } from "../../src/db/tables/users.ts";
import {
  resetDb,
  seedAccessToken,
  seedLocalActor,
  seedRemotePost,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";

/**
 * M5: Misskey P0 endpoints.
 *
 * Misskey clients post JSON with the token in the `i` field, so the helper
 * does the same. Reads are allowed without it.
 */

interface MisskeyNote {
  id: string;
  text: string | null;
  cw: string | null;
  userId: string;
  visibility: string;
  reactionCount: number;
  reactions: Record<string, number>;
  myReaction: string | null;
  renoteCount: number;
  repliesCount: number;
  replyId: string | null;
  renoteId: string | null;
  renote: MisskeyNote | null;
}

async function call<T = unknown>(
  path: string,
  body: Record<string, unknown> = {},
  token?: string,
): Promise<{ status: number; body: T }> {
  const response = await app.request(
    `/api/${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(token == null ? body : { ...body, i: token }),
    },
    env,
  );
  const text = await response.text();
  return {
    status: response.status,
    body: (text === "" ? null : JSON.parse(text)) as T,
  };
}

let alice: UserRecord;
let bob: UserRecord;
let aliceToken: string;
let bobToken: string;

beforeEach(async () => {
  await resetDb(env.DB);
  alice = await seedUser(env.DB, { username: "alice", displayName: "Alice" });
  bob = await seedUser(env.DB, { username: "bob", displayName: "Bob" });
  await seedLocalActor(env.DB, alice);
  await seedLocalActor(env.DB, bob);
  aliceToken = await seedAccessToken(
    env.DB,
    alice.id,
    "read:account write:notes",
  );
  bobToken = await seedAccessToken(env.DB, bob.id, "read:account write:notes");
});

async function createNote(
  token: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<MisskeyNote> {
  const { status, body } = await call<{ createdNote: MisskeyNote }>(
    "notes/create",
    { text, ...extra },
    token,
  );
  expect(status).toBe(200);
  return body.createdNote;
}

describe("instance endpoints", () => {
  it("serves meta and stats", async () => {
    const meta = await call<{ name: string; features: unknown }>("meta");
    expect(meta.status).toBe(200);
    expect(meta.body.name).toBe("milight");

    expect((await call<{ notesCount: number }>("stats")).body.notesCount).toBe(
      0,
    );
  });
});

describe("i", () => {
  it("returns the authenticated user and updates the profile", async () => {
    const me = await call<{ id: string; username: string }>(
      "i",
      {},
      aliceToken,
    );
    expect(me.status).toBe(200);
    expect(me.body.username).toBe("alice");

    const updated = await call<{ name: string; description: string }>(
      "i/update",
      { name: "Alice A", description: "hello" },
      aliceToken,
    );
    expect(updated.body.name).toBe("Alice A");
    expect(updated.body.description).toBe("hello");
  });

  it("requires authentication", async () => {
    expect((await call("i")).status).toBe(401);
  });
});

describe("notes", () => {
  it("creates, reads, and deletes a note", async () => {
    const note = await createNote(aliceToken, "hello misskey #topic");
    expect(note.text).toBe("hello misskey #topic");

    const shown = await call<MisskeyNote>("notes/show", { noteId: note.id });
    expect(shown.body.id).toBe(note.id);

    const local = await call<MisskeyNote[]>("notes/local-timeline");
    expect(local.body.map((item) => item.id)).toContain(note.id);

    const deleted = await call("notes/delete", { noteId: note.id }, aliceToken);
    expect(deleted.status).toBe(204);
    expect((await call("notes/show", { noteId: note.id })).status).toBe(404);
  });

  it("returns mentions, replies, children, and conversation", async () => {
    const parent = await createNote(aliceToken, "parent post");
    const reply = await createNote(bobToken, "@alice hi", {
      replyId: parent.id,
    });

    const mentions = await call<MisskeyNote[]>(
      "notes/mentions",
      {},
      aliceToken,
    );
    expect(mentions.body.map((item) => item.id)).toContain(reply.id);

    const replies = await call<MisskeyNote[]>(
      "notes/replies",
      { noteId: parent.id },
      aliceToken,
    );
    expect(replies.body.map((item) => item.id)).toContain(reply.id);

    const children = await call<MisskeyNote[]>("notes/children", {
      noteId: parent.id,
    });
    expect(children.body.map((item) => item.id)).toContain(reply.id);

    const conversation = await call<MisskeyNote[]>("notes/conversation", {
      noteId: reply.id,
    });
    // Misskey returns the reply chain (ancestors), nearest parent first.
    expect(conversation.body.map((item) => item.id)).toEqual([parent.id]);
  });

  it("supports home and hybrid timelines", async () => {
    const note = await createNote(aliceToken, "timeline note");
    await call("following/create", { userId: alice.id }, bobToken);

    const home = await call<MisskeyNote[]>("notes/timeline", {}, bobToken);
    expect(home.body.map((item) => item.id)).toContain(note.id);

    const hybrid = await call<MisskeyNote[]>(
      "notes/hybrid-timeline",
      {},
      bobToken,
    );
    expect(hybrid.body.map((item) => item.id)).toContain(note.id);
  });
});

describe("reactions and favourites", () => {
  it("adds and removes a reaction with a notification", async () => {
    const note = await createNote(aliceToken, "react to me");
    const created = await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "👍" },
      bobToken,
    );
    expect(created.status).toBe(204);

    const shown = await call<MisskeyNote>(
      "notes/show",
      { noteId: note.id },
      bobToken,
    );
    expect(shown.body.reactionCount).toBe(1);
    expect(shown.body.reactions).toEqual({ "👍": 1 });
    expect(shown.body.myReaction).toBe("👍");

    const list = await call<Array<{ type: string }>>("notes/reactions", {
      noteId: note.id,
    });
    expect(list.body.map((item) => item.type)).toEqual(["👍"]);

    const notifications = await call<Array<{ type: string; reaction: string }>>(
      "i/notifications",
      {},
      aliceToken,
    );
    expect(
      notifications.body.find((item) => item.type === "reaction")?.reaction,
    ).toBe("👍");

    await call("notes/reactions/delete", { noteId: note.id }, bobToken);
    const after = await call<MisskeyNote>("notes/show", { noteId: note.id });
    expect(after.body.reactionCount).toBe(0);
  });

  it("favourites and lists favourites", async () => {
    const note = await createNote(aliceToken, "favourite me");
    await call("notes/favorites/create", { noteId: note.id }, bobToken);

    const favorites = await call<
      Array<{ id: string; noteId: string; note: MisskeyNote }>
    >("i/favorites", {}, bobToken);
    expect(favorites.body.map((item) => item.note.id)).toContain(note.id);

    await call("notes/favorites/delete", { noteId: note.id }, bobToken);
    const after = await call<unknown[]>("i/favorites", {}, bobToken);
    expect(after.body).toEqual([]);
  });
});

describe("renotes", () => {
  it("creates and removes a renote", async () => {
    const note = await createNote(aliceToken, "renote me");
    const renoted = await call<{ createdNote: MisskeyNote }>(
      "notes/create",
      { renoteId: note.id },
      bobToken,
    );
    expect(renoted.body.createdNote.id).not.toBe(note.id);
    expect(renoted.body.createdNote.renoteId).toBe(note.id);

    const renotes = await call<Array<{ renoteId: string }>>("notes/renotes", {
      noteId: note.id,
    });
    expect(renotes.body.map((item) => item.renoteId)).toEqual([note.id]);

    const shown = await call<MisskeyNote>("notes/show", { noteId: note.id });
    expect(shown.body.renoteCount).toBe(1);

    await call("notes/unrenote", { noteId: note.id }, bobToken);
    const after = await call<MisskeyNote>("notes/show", { noteId: note.id });
    expect(after.body.renoteCount).toBe(0);
  });
});

describe("following and users", () => {
  it("follows, lists, and reports the relation", async () => {
    const followed = await call<{ id: string }>(
      "following/create",
      { userId: alice.id },
      bobToken,
    );
    expect(followed.body.id).toBe(alice.id);

    const list = await call<Array<{ followee: { id: string } }>>(
      "following/list",
      {},
      bobToken,
    );
    expect(list.body.map((item) => item.followee.id)).toContain(alice.id);

    const relation = await call<
      Array<{ isFollowing: boolean; isFollowed: boolean }>
    >("users/relation", { userId: alice.id }, bobToken);
    expect(relation.body[0]?.isFollowing).toBe(true);
    expect(relation.body[0]?.isFollowed).toBe(false);

    await call("following/delete", { userId: alice.id }, bobToken);
    const after = await call<Array<{ isFollowing: boolean }>>(
      "users/relation",
      { userId: alice.id },
      bobToken,
    );
    expect(after.body[0]?.isFollowing).toBe(false);
  });

  it("returns users, notes, followers, and reacted notes", async () => {
    const note = await createNote(aliceToken, "reacted note");
    await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "⭐" },
      bobToken,
    );
    await call("following/create", { userId: alice.id }, bobToken);

    const users = await call<Array<{ id: string }>>("users");
    expect(users.body.map((item) => item.id)).toContain(alice.id);

    const show = await call<{ username: string }>("users/show", {
      username: "alice",
    });
    expect(show.body.username).toBe("alice");

    const notes = await call<MisskeyNote[]>("users/notes", {
      userId: alice.id,
    });
    expect(notes.body.map((item) => item.id)).toContain(note.id);

    const followers = await call<
      Array<{ followerId: string; follower: { id: string } }>
    >("users/followers", {
      userId: alice.id,
    });
    expect(followers.body.map((item) => item.follower.id)).toContain(bob.id);

    const reactions = await call<Array<{ type: string; note: MisskeyNote }>>(
      "users/reactions",
      {
        userId: bob.id,
      },
    );
    expect(reactions.body.map((item) => item.note.id)).toContain(note.id);
    expect(reactions.body[0]?.type).toBe("⭐");
  });
});

describe("notifications and hashtags", () => {
  it("marks notifications read and flushes them", async () => {
    await call("following/create", { userId: alice.id }, bobToken);

    const unread = await call<Array<{ isRead: boolean }>>(
      "i/notifications",
      {},
      aliceToken,
    );
    expect(unread.body.some((item) => !item.isRead)).toBe(true);

    await call("notifications/mark-all-as-read", {}, aliceToken);
    const read = await call<Array<{ isRead: boolean }>>(
      "i/notifications",
      {},
      aliceToken,
    );
    expect(read.body.every((item) => item.isRead)).toBe(true);

    await call("notifications/flush", {}, aliceToken);
    const empty = await call<unknown[]>("i/notifications", {}, aliceToken);
    expect(empty.body).toEqual([]);
  });

  it("serves hashtag trend, search, show, and list", async () => {
    await createNote(aliceToken, "hello #topic #fediverse");

    const trend =
      await call<Array<{ tag: string; noteCount: number }>>("hashtags/trend");
    expect(trend.body.map((item) => item.tag)).toContain("topic");

    const search = await call<string[]>("hashtags/search", { query: "top" });
    expect(search.body).toContain("topic");

    const show = await call<{ tag: string; noteCount: number }>(
      "hashtags/show",
      {
        tag: "topic",
      },
    );
    expect(show.body.noteCount).toBe(1);

    const list = await call<Array<{ tag: string }>>("hashtags/list");
    expect(list.body.map((item) => item.tag)).toContain("fediverse");
  });
});

describe("ap lookup", () => {
  it("returns a note or user by URI", async () => {
    const note = await createNote(aliceToken, "ap lookup");
    const uri = `http://localhost:8787/users/alice/statuses/${note.id}`;

    const noteObject = await call<{ type: string; object: MisskeyNote }>(
      "ap/get",
      { uri },
      aliceToken,
    );
    expect(noteObject.body.type).toBe("Note");
    expect(noteObject.body.object.id).toBe(note.id);

    const userObject = await call<{ type: string }>(
      "ap/show",
      { uri: `http://localhost:8787/users/alice` },
      aliceToken,
    );
    expect(userObject.body.type).toBe("User");
  });

  it("requires authentication", async () => {
    const note = await createNote(aliceToken, "ap auth");
    const uri = `http://localhost:8787/users/alice/statuses/${note.id}`;

    const response = await call("ap/get", { uri });
    expect(response.status).toBe(401);
  });

  it("hides a followers-only note from another user", async () => {
    const note = await createNote(aliceToken, "ap secret", {
      visibility: "followers",
    });
    const uri = `http://localhost:8787/users/alice/statuses/${note.id}`;

    for (const endpoint of ["ap/get", "ap/show"]) {
      const response = await call(endpoint, { uri }, bobToken);
      expect(response.status).toBe(404);
    }
    const anonymous = await call("ap/show", { uri });
    expect(anonymous.status).toBe(401);
  });
});

describe("note visibility", () => {
  it("hides followers-only notes from non-followers", async () => {
    const note = await createNote(aliceToken, "followers only", {
      visibility: "followers",
    });
    expect((await call("notes/show", { noteId: note.id })).status).toBe(404);

    await call("following/create", { userId: alice.id }, bobToken);
    const shown = await call<MisskeyNote>(
      "notes/show",
      { noteId: note.id },
      bobToken,
    );
    expect(shown.status).toBe(200);
    expect(shown.body.id).toBe(note.id);
  });

  it("keeps specified notes to the author", async () => {
    const note = await createNote(aliceToken, "direct", {
      visibility: "specified",
    });
    expect(
      (await call("notes/show", { noteId: note.id }, bobToken)).status,
    ).toBe(404);
    expect(
      (await call("notes/show", { noteId: note.id }, aliceToken)).status,
    ).toBe(200);
  });

  it("filters invisible replies out of children and conversation", async () => {
    const parent = await createNote(aliceToken, "parent");
    const secret = await createNote(bobToken, "secret reply", {
      replyId: parent.id,
      visibility: "specified",
    });

    const children = await call<MisskeyNote[]>("notes/children", {
      noteId: parent.id,
    });
    expect(children.body.map((item) => item.id)).not.toContain(secret.id);

    const conversation = await call<MisskeyNote[]>("notes/conversation", {
      noteId: parent.id,
    });
    expect(conversation.body.map((item) => item.id)).not.toContain(secret.id);
  });
});

describe("security: visibility and scopes", () => {
  it("hides non-public notes from mentions, replies, and reactions", async () => {
    const mention = await createNote(bobToken, "@alice hidden mention", {
      visibility: "followers",
    });
    const mentions = await call<MisskeyNote[]>(
      "notes/mentions",
      {},
      aliceToken,
    );
    expect(mentions.body.map((item) => item.id)).not.toContain(mention.id);

    const parent = await createNote(aliceToken, "public parent");
    const reply = await createNote(bobToken, "hidden reply", {
      replyId: parent.id,
      visibility: "followers",
    });
    const replies = await call<MisskeyNote[]>("notes/replies", {
      noteId: parent.id,
    });
    expect(replies.body.map((item) => item.id)).not.toContain(reply.id);

    const secret = await createNote(aliceToken, "own secret", {
      visibility: "followers",
    });
    await call(
      "notes/reactions/create",
      { noteId: secret.id, reaction: "⭐" },
      aliceToken,
    );
    const reactions = await call<Array<{ note: MisskeyNote }>>(
      "users/reactions",
      { userId: alice.id },
    );
    expect(reactions.body.map((item) => item.note.id)).not.toContain(secret.id);
  });

  it("rejects reblogging a direct note through the Mastodon API", async () => {
    const note = await createNote(aliceToken, "direct to bob", {
      visibility: "specified",
      visibleUserIds: [bob.id],
    });
    const response = await app.request(
      `${TEST_ORIGIN}/api/v1/statuses/${note.id}/reblog`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${bobToken}` },
      },
      env,
    );
    expect(response.status).toBe(422);
    const row = await env.DB.prepare(
      "select count(*) as total from announces",
    ).first<{ total: number }>();
    expect(row?.total).toBe(0);
  });

  it("refuses writes without a write scope", async () => {
    const readOnly = await seedAccessToken(env.DB, bob.id, "read:account");
    const created = await call("notes/create", { text: "nope" }, readOnly);
    expect(created.status).toBe(403);
    expect((created.body as { error: { code: string } }).error.code).toBe(
      "PERMISSION_DENIED",
    );
  });

  it("refuses to renote an invisible note", async () => {
    const note = await createNote(aliceToken, "secret", {
      visibility: "followers",
    });
    const renoted = await call("notes/create", { renoteId: note.id }, bobToken);
    expect(renoted.status).toBe(404);
  });

  it("rejects an unknown visibility", async () => {
    const result = await call(
      "notes/create",
      {
        text: "x",
        visibility: "bogus",
      },
      aliceToken,
    );
    expect(result.status).toBe(400);
  });

  it("excludes home notes from local and global timelines", async () => {
    const note = await createNote(aliceToken, "home only", {
      visibility: "home",
    });
    const local = await call<MisskeyNote[]>("notes/local-timeline");
    const global = await call<MisskeyNote[]>("notes/global-timeline");
    expect(local.body.map((item) => item.id)).not.toContain(note.id);
    expect(global.body.map((item) => item.id)).not.toContain(note.id);
  });

  it("rejects a reply to an invisible parent and inherits visibility", async () => {
    const parent = await createNote(aliceToken, "parent", {
      visibility: "followers",
    });
    const rejected = await call(
      "notes/create",
      { text: "reply", replyId: parent.id },
      bobToken,
    );
    expect(rejected.status).toBe(404);

    await call("following/create", { userId: alice.id }, bobToken);
    const reply = await createNote(bobToken, "reply", {
      replyId: parent.id,
    });
    expect(reply.visibility).toBe("followers");
  });
});

describe("correctness: renotes, children, reactions, social", () => {
  it("returns a renote Note from create and by id", async () => {
    const original = await createNote(aliceToken, "original");
    const renote = await createNote(bobToken, "", {
      renoteId: original.id,
    });
    expect(renote.id).not.toBe(original.id);
    expect(renote.renoteId).toBe(original.id);
    expect(renote.renote?.id).toBe(original.id);

    const shown = await call<MisskeyNote>("notes/show", {
      noteId: renote.id,
    });
    expect(shown.body.renoteId).toBe(original.id);
    expect(shown.body.renote?.id).toBe(original.id);

    const renotes = await call<MisskeyNote[]>("notes/renotes", {
      noteId: original.id,
    });
    expect(renotes.body.map((item) => item.id)).toEqual([renote.id]);
    expect(renotes.body[0]!.renote?.id).toBe(original.id);
  });

  it("orders children newest first and pages by untilId", async () => {
    const parent = await createNote(aliceToken, "parent");
    const first = await createNote(bobToken, "first", {
      replyId: parent.id,
    });
    const second = await createNote(bobToken, "second", {
      replyId: parent.id,
    });
    const third = await createNote(bobToken, "third", {
      replyId: parent.id,
    });

    const page = await call<MisskeyNote[]>("notes/children", {
      noteId: parent.id,
      limit: 2,
    });
    expect(page.body.map((item) => item.id)).toEqual([third.id, second.id]);

    const next = await call<MisskeyNote[]>("notes/children", {
      noteId: parent.id,
      untilId: second.id,
    });
    expect(next.body.map((item) => item.id)).toEqual([first.id]);
  });

  it("rejects invalid reactions and does not duplicate notifications", async () => {
    const note = await createNote(aliceToken, "react");
    const invalid = await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "hello" },
      bobToken,
    );
    expect(invalid.status).toBe(400);

    const created = await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "👍" },
      bobToken,
    );
    expect(created.status).toBe(204);
    const again = await call<{ error: { code: string } }>(
      "notes/reactions/create",
      { noteId: note.id, reaction: "👍" },
      bobToken,
    );
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe("ALREADY_REACTED");

    const notifications = await call<Array<{ type: string }>>(
      "i/notifications",
      {},
      aliceToken,
    );
    expect(
      notifications.body.filter((item) => item.type === "reaction"),
    ).toHaveLength(1);
  });

  it("does not notify on a favourite", async () => {
    const note = await createNote(aliceToken, "favourite");
    await call("notes/favorites/create", { noteId: note.id }, bobToken);
    const notifications = await call<Array<{ type: string }>>(
      "i/notifications",
      {},
      aliceToken,
    );
    expect(notifications.body).toHaveLength(0);
  });

  it("rejects a duplicate follow with ALREADY_FOLLOWING", async () => {
    await call("following/create", { userId: alice.id }, bobToken);
    const again = await call<{ error: { code: string } }>(
      "following/create",
      { userId: alice.id },
      bobToken,
    );
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe("ALREADY_FOLLOWING");
  });

  it("returns relation flags from users/show", async () => {
    await call("following/create", { userId: alice.id }, bobToken);
    const forBob = await call<{ isFollowing: boolean; isFollowed: boolean }>(
      "users/show",
      { userId: alice.id },
      bobToken,
    );
    expect(forBob.body.isFollowing).toBe(true);
    expect(forBob.body.isFollowed).toBe(false);

    const forAlice = await call<{ isFollowing: boolean; isFollowed: boolean }>(
      "users/show",
      { userId: bob.id },
      aliceToken,
    );
    expect(forAlice.body.isFollowing).toBe(false);
    expect(forAlice.body.isFollowed).toBe(true);
  });

  it("counts reactions, replies, and renotes in stats", async () => {
    const note = await createNote(aliceToken, "stats");
    await createNote(bobToken, "reply", { replyId: note.id });
    await createNote(bobToken, "", { renoteId: note.id });
    await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "👍" },
      bobToken,
    );

    const stats = await call<{
      reactionsCount: number;
      repliesCount: number;
      renotesCount: number;
    }>("stats");
    expect(stats.body.reactionsCount).toBe(1);
    expect(stats.body.repliesCount).toBe(1);
    expect(stats.body.renotesCount).toBe(1);
  });

  it("keeps the viewer's specified notes in the hybrid timeline", async () => {
    const note = await createNote(aliceToken, "specified", {
      visibility: "specified",
    });
    const hybrid = await call<MisskeyNote[]>(
      "notes/hybrid-timeline",
      {},
      aliceToken,
    );
    expect(hybrid.body.map((item) => item.id)).toContain(note.id);
  });
});

describe("official Misskey client compatibility", () => {
  it("includes the meta fields the client reads without guards", async () => {
    const { body } = await call<{
      clientOptions: Record<string, unknown>;
      policies: Record<string, unknown>;
      ads: unknown[];
    }>("meta");
    expect(body.clientOptions).toMatchObject({ entrancePageStyle: "classic" });
    expect(body.policies).toMatchObject({ ltlAvailable: true });
    expect(body.ads).toEqual([]);
  });

  it("returns MeDetailed fields and user policies", async () => {
    const { body } = await call<{
      policies: Record<string, unknown>;
      unreadAnnouncements: unknown[];
      achievements: unknown[];
    }>("i", {}, aliceToken);
    expect(body.policies).toMatchObject({ ltlAvailable: true });
    expect(body.unreadAnnouncements).toEqual([]);
    expect(body.achievements).toEqual([]);
  });

  it("stores registry entries per scope and key", async () => {
    const scope = ["client", "settings"];
    expect(
      (
        await call(
          "i/registry/set",
          { scope, key: "theme", value: { dark: true } },
          aliceToken,
        )
      ).status,
    ).toBe(204);

    const get = await call<Record<string, unknown>>(
      "i/registry/get",
      { scope, key: "theme" },
      aliceToken,
    );
    expect(get.status).toBe(200);
    expect(get.body).toEqual({ dark: true });

    const all = await call<Record<string, unknown>>(
      "i/registry/get-all",
      { scope },
      aliceToken,
    );
    expect(all.body).toEqual({ theme: { dark: true } });

    const keys = await call<string[]>("i/registry/keys", { scope }, aliceToken);
    expect(keys.body).toEqual(["theme"]);

    expect(
      (await call("i/registry/remove", { scope, key: "theme" }, aliceToken))
        .status,
    ).toBe(204);
    expect(
      (await call("i/registry/get", { scope, key: "theme" }, aliceToken))
        .status,
    ).toBe(404);
  });

  it("keeps registry scopes isolated between accounts", async () => {
    const scope = ["client", "settings"];
    await call(
      "i/registry/set",
      { scope, key: "theme", value: "alice" },
      aliceToken,
    );
    const bobView = await call<Record<string, unknown>>(
      "i/registry/get-all",
      { scope },
      bobToken,
    );
    expect(bobView.body).toEqual({});
  });

  it("serves notifications-grouped as individual notifications", async () => {
    const { status, body } = await call<unknown[]>(
      "i/notifications-grouped",
      {},
      aliceToken,
    );
    expect(status).toBe(200);
    expect(Array.isArray(body)).toBe(true);
  });

  it("returns an empty custom emoji collection", async () => {
    const { status, body } = await call<{ emojis: unknown[] }>("emojis");
    expect(status).toBe(200);
    expect(body.emojis).toEqual([]);
  });

  it("answers hashtags/trend over GET", async () => {
    const response = await app.request("/api/hashtags/trend", {}, env);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it("rejects unknown achievement names", async () => {
    const result = await call(
      "i/claim-achievement",
      { name: "future-achievement" },
      aliceToken,
    );
    expect(result.status).toBe(400);
    expect((result.body as { error: { code: string } }).error.code).toBe(
      "INVALID_PARAM",
    );
  });

  it("records achievement claims and exposes them via i", async () => {
    const claimed = await call(
      "i/claim-achievement",
      { name: "notes1" },
      aliceToken,
    );
    expect(claimed.status).toBe(204);

    const me = await call<{ achievements: Array<{ name: string }> }>(
      "i",
      {},
      aliceToken,
    );
    expect(me.body.achievements.map((achievement) => achievement.name)).toEqual(
      ["notes1"],
    );
  });
});

describe("Misskey discovery endpoints", () => {
  it("groups consecutive reactions and renotes", async () => {
    const carol = await seedUser(env.DB, { username: "carol" });
    await seedLocalActor(env.DB, carol);
    const carolToken = await seedAccessToken(
      env.DB,
      carol.id,
      "read:account write:notes",
    );

    const note = await createNote(aliceToken, "group me");
    await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "👍" },
      bobToken,
    );
    await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "🎉" },
      carolToken,
    );
    await call("notes/create", { renoteId: note.id }, bobToken);
    await call("notes/create", { renoteId: note.id }, carolToken);

    const grouped = await call<
      Array<{
        type: string;
        note: { id: string };
        reactions?: unknown[];
        users?: unknown[];
      }>
    >("i/notifications-grouped", {}, aliceToken);

    const reactionGroup = grouped.body.find(
      (item) => item.type === "reaction:grouped",
    );
    expect(reactionGroup?.note.id).toBe(note.id);
    expect(reactionGroup?.reactions).toHaveLength(2);

    const renoteGroup = grouped.body.find(
      (item) => item.type === "renote:grouped",
    );
    expect(renoteGroup?.note.id).toBe(note.id);
    expect(renoteGroup?.users).toHaveLength(2);
  });

  it("serves the tag timeline", async () => {
    const note = await createNote(aliceToken, "tagged #topic");
    const result = await call<MisskeyNote[]>("notes/search-by-tag", {
      tag: "topic",
    });
    expect(result.status).toBe(200);
    expect(result.body.map((item) => item.id)).toContain(note.id);
  });

  it("serves featured notes from public local posts", async () => {
    const note = await createNote(aliceToken, "featured candidate");
    const result = await call<MisskeyNote[]>("notes/featured");
    expect(result.status).toBe(200);
    expect(result.body.map((item) => item.id)).toContain(note.id);
  });

  it("suggests local users for pinned-users", async () => {
    const result = await call<Array<{ username: string }>>("pinned-users");
    expect(result.status).toBe(200);
    expect(result.body).toEqual([]);
  });

  it("lists known remote instances from actors", async () => {
    await seedRemotePost(env.DB, {
      username: "remote",
      domain: "remote.example",
      content: "hello from remote",
    });

    const result = await call<
      Array<{ host: string; usersCount: number; notesCount: number }>
    >("federation/instances", { limit: 10 });
    expect(result.status).toBe(200);
    expect(
      result.body.find((instance) => instance.host === "remote.example"),
    ).toMatchObject({ usersCount: 1, notesCount: 1 });
  });
});

describe("profile fields and quotes", () => {
  it("updates and exposes profile fields", async () => {
    const updated = await call<Record<string, unknown>>(
      "i/update",
      {
        name: "Alice A",
        description: "hello",
        location: "Tokyo",
        birthday: "2000-01-02",
        lang: "ja-JP",
        fields: [{ name: "site", value: "https://example.com" }],
        isCat: true,
        isExplorable: false,
      },
      aliceToken,
    );
    expect(updated.status).toBe(200);
    expect(updated.body).toMatchObject({
      name: "Alice A",
      description: "hello",
      location: "Tokyo",
      birthday: "2000-01-02",
      lang: "ja-JP",
      isCat: true,
      isExplorable: false,
      fields: [{ name: "site", value: "https://example.com" }],
    });

    const shown = await call<Record<string, unknown>>("users/show", {
      userId: alice.id,
    });
    expect(shown.body).toMatchObject({
      location: "Tokyo",
      birthday: "2000-01-02",
      fields: [{ name: "site", value: "https://example.com" }],
    });
  });

  it("persists followedMessage and notification receive config", async () => {
    const updated = await call<{
      followedMessage: string | null;
      notificationRecieveConfig: Record<string, { type: string }>;
      loggedInDays: number;
    }>(
      "i/update",
      {
        followedMessage: "thanks for following",
        notificationRecieveConfig: { reaction: { type: "never" } },
      },
      aliceToken,
    );
    expect(updated.status).toBe(200);
    expect(updated.body.followedMessage).toBe("thanks for following");
    expect(updated.body.notificationRecieveConfig).toEqual({
      reaction: { type: "never" },
    });
    expect(updated.body.loggedInDays).toBeGreaterThanOrEqual(1);
  });

  it("returns the drive file ids used for avatar and banner", async () => {
    const file = await insertFile(env.DB, {
      id: crypto.randomUUID(),
      userId: alice.id,
      name: "avatar.png",
      type: "image/png",
      size: 3,
      key: `files/${crypto.randomUUID()}`,
      url: "http://localhost:8787/files/avatar.png",
      isSensitive: false,
      createdAt: new Date().toISOString(),
    });
    const updated = await call<{ avatarId: string | null }>(
      "i/update",
      { avatarId: file.id },
      aliceToken,
    );
    expect(updated.status).toBe(200);
    expect(updated.body.avatarId).toBe(file.id);

    const me = await call<{ avatarId: string | null }>("i", {}, aliceToken);
    expect(me.body.avatarId).toBe(file.id);
  });

  it("rejects an invalid birthday", async () => {
    const result = await call(
      "i/update",
      { birthday: "not-a-date" },
      aliceToken,
    );
    expect(result.status).toBe(400);
  });

  it("creates a quote note and keeps pure renotes separate", async () => {
    const original = await createNote(aliceToken, "quote target");

    const quote = await call<{
      createdNote: MisskeyNote & { renoteId: string | null };
    }>(
      "notes/create",
      { text: "quoting this", renoteId: original.id },
      bobToken,
    );
    expect(quote.body.createdNote.renoteId).toBe(original.id);
    expect(quote.body.createdNote.renote?.id).toBe(original.id);

    const pure = await call<{ createdNote: MisskeyNote }>(
      "notes/create",
      { renoteId: original.id },
      bobToken,
    );
    expect(pure.body.createdNote.renote?.id).toBe(original.id);

    const renotes = await call<MisskeyNote[]>("notes/renotes", {
      noteId: original.id,
    });
    expect(renotes.body.map((note) => note.id)).toContain(
      quote.body.createdNote.id,
    );
  });

  it("returns reaction diffs for show-partial-bulk", async () => {
    const note = await createNote(aliceToken, "partial bulk");
    await call(
      "notes/reactions/create",
      { noteId: note.id, reaction: "👍" },
      bobToken,
    );

    const result = await call<
      Array<{ id: string; reactions: Record<string, number> }>
    >("notes/show-partial-bulk", { noteIds: [note.id, "missing"] });
    expect(result.status).toBe(200);
    expect(result.body).toHaveLength(1);
    expect(result.body[0]).toMatchObject({
      id: note.id,
      reactions: { "👍": 1 },
    });
  });

  it("reports favourite state for notes/state", async () => {
    const note = await createNote(aliceToken, "state check");
    await call("notes/favorites/create", { noteId: note.id }, bobToken);

    const result = await call<{ isFavorited: boolean; isMutedThread: boolean }>(
      "notes/state",
      { noteId: note.id },
      bobToken,
    );
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ isFavorited: true, isMutedThread: false });
  });

  it("serves achievements for a user", async () => {
    await call("i/claim-achievement", { name: "notes1" }, aliceToken);
    const result = await call<Array<{ name: string }>>("users/achievements", {
      userId: alice.id,
    });
    expect(result.status).toBe(200);
    expect(result.body.map((achievement) => achievement.name)).toContain(
      "notes1",
    );
  });

  it("returns profile activity charts", async () => {
    await createNote(aliceToken, "chart note");
    await call("following/create", { userId: alice.id }, bobToken);

    const notes = await call<{
      diffs: {
        normal: number[];
        reply: number[];
        renote: number[];
        withFile: number[];
      };
    }>("charts/user/notes", { userId: alice.id, limit: 7 });
    expect(notes.status).toBe(200);
    expect(notes.body.diffs.normal).toHaveLength(7);
    expect(notes.body.diffs.normal.at(-1)).toBeGreaterThanOrEqual(1);

    const following = await call<{
      local: { followers: { inc: number[] } };
    }>("charts/user/following", { userId: alice.id, limit: 7 });
    expect(following.status).toBe(200);
    expect(following.body.local.followers.inc.at(-1)).toBe(1);
  });
});

describe("request validation (valibot)", () => {
  it("rejects an oversized note", async () => {
    const result = await call(
      "notes/create",
      { text: "a".repeat(5001) },
      aliceToken,
    );
    expect(result.status).toBe(400);
    expect((result.body as { error: { code: string } }).error.code).toBe(
      "INVALID_PARAM",
    );
  });

  it("requires text or a renote target", async () => {
    const result = await call("notes/create", {}, aliceToken);
    expect(result.status).toBe(400);
    expect((result.body as { error: { code: string } }).error.code).toBe(
      "INVALID_PARAM",
    );
  });

  it("requires a tag for search-by-tag", async () => {
    const result = await call("notes/search-by-tag", {});
    expect(result.status).toBe(400);
    expect((result.body as { error: { code: string } }).error.code).toBe(
      "INVALID_PARAM",
    );
  });

  it("requires a userId for profile charts", async () => {
    const result = await call("charts/user/notes", {});
    expect(result.status).toBe(400);
    expect((result.body as { error: { code: string } }).error.code).toBe(
      "INVALID_PARAM",
    );
  });

  it("rejects too many profile fields", async () => {
    const result = await call(
      "i/update",
      {
        fields: Array.from({ length: 17 }, (_, index) => ({
          name: `f${index}`,
          value: "v",
        })),
      },
      aliceToken,
    );
    expect(result.status).toBe(400);
    expect((result.body as { error: { code: string } }).error.code).toBe(
      "INVALID_PARAM",
    );
  });
});

describe("timelines, notifications, and note filters", () => {
  it("merges pure renotes into timelines", async () => {
    const original = await createNote(aliceToken, "boost target");
    const boost = await call<{ createdNote: { id: string } }>(
      "notes/create",
      { renoteId: original.id },
      bobToken,
    );

    const timeline = await call<
      Array<{
        id: string;
        text: string | null;
        renoteId: string | null;
        renote: MisskeyNote | null;
      }>
    >("notes/local-timeline");
    expect(
      timeline.body.find((note) => note.id === boost.body.createdNote.id),
    ).toMatchObject({
      text: null,
      renoteId: original.id,
      renote: { id: original.id },
    });
  });

  it("creates reply, quote, and mention notifications", async () => {
    const original = await createNote(aliceToken, "notification base");
    const reply = await createNote(bobToken, "@alice reply", {
      replyId: original.id,
    });
    const quote = await createNote(bobToken, "quote text", {
      renoteId: original.id,
    });
    const mention = await createNote(bobToken, "@alice mention only");

    const notifications = await call<
      Array<{ type: string; note: MisskeyNote | null }>
    >("i/notifications", { limit: 50 }, aliceToken);
    expect(notifications.status).toBe(200);
    expect(
      notifications.body.some(
        (item) => item.type === "reply" && item.note?.id === reply.id,
      ),
    ).toBe(true);
    expect(
      notifications.body.some(
        (item) => item.type === "quote" && item.note?.id === quote.id,
      ),
    ).toBe(true);
    expect(
      notifications.body.some(
        (item) => item.type === "mention" && item.note?.id === mention.id,
      ),
    ).toBe(true);
  });

  it("filters the notes list by reply, renote, local, and host", async () => {
    const normal = await createNote(aliceToken, "normal list note");
    const reply = await createNote(bobToken, "reply list note", {
      replyId: normal.id,
    });
    const quote = await createNote(bobToken, "quote list note", {
      renoteId: normal.id,
    });
    const remote = await seedRemotePost(env.DB, {
      username: "remote",
      domain: "remote.example",
      content: "remote list note",
    });

    const replies = await call<MisskeyNote[]>("notes", { reply: true });
    expect(replies.body.map((note) => note.id)).toContain(reply.id);
    expect(replies.body.map((note) => note.id)).not.toContain(normal.id);

    const nonReplies = await call<MisskeyNote[]>("notes", { reply: false });
    expect(nonReplies.body.map((note) => note.id)).toContain(normal.id);
    expect(nonReplies.body.map((note) => note.id)).not.toContain(reply.id);

    const quotes = await call<MisskeyNote[]>("notes", { renote: true });
    expect(quotes.body.map((note) => note.id)).toContain(quote.id);

    const remoteNotes = await call<MisskeyNote[]>("notes", {
      host: "remote.example",
    });
    expect(remoteNotes.body.map((note) => note.id)).toContain(remote.post.id);

    const localNotes = await call<Array<{ user: { host: string | null } }>>(
      "notes",
      { local: true },
    );
    expect(localNotes.body.every((note) => note.user.host == null)).toBe(true);

    const withFiles = await call<MisskeyNote[]>("notes", { withFiles: true });
    expect(withFiles.body).toEqual([]);
  });
});

describe("official client payload parity", () => {
  it("accepts a pure renote whose text is null", async () => {
    const original = await createNote(aliceToken, "renote source");
    const renoted = await call<{ createdNote: MisskeyNote }>(
      "notes/create",
      { text: null, renoteId: original.id },
      bobToken,
    );
    expect(renoted.status).toBe(200);
    expect(renoted.body.createdNote.renoteId).toBe(original.id);

    // The official client un-renotes via notes/delete with the wrapper id.
    expect(
      (
        await call(
          "notes/delete",
          { noteId: renoted.body.createdNote.id },
          bobToken,
        )
      ).status,
    ).toBe(204);
    expect(
      (await call("notes/show", { noteId: renoted.body.createdNote.id }))
        .status,
    ).toBe(404);
  });

  it("accepts a media-only note whose text is null", async () => {
    const file = await insertFile(env.DB, {
      id: crypto.randomUUID(),
      userId: alice.id,
      name: "photo.png",
      type: "image/png",
      size: 3,
      key: `files/${crypto.randomUUID()}`,
      url: "http://localhost:8787/files/photo.png",
      isSensitive: false,
      createdAt: new Date().toISOString(),
    });
    const created = await call<{ createdNote: MisskeyNote }>(
      "notes/create",
      { text: null, fileIds: [file.id] },
      aliceToken,
    );
    expect(created.status).toBe(200);
    expect(created.body.createdNote.text).toBeNull();
    expect(created.body.createdNote.id).toBeTruthy();
  });

  it("accepts the profile null payload the settings page sends", async () => {
    const updated = await call<{
      name: string | null;
      description: string | null;
      location: string | null;
    }>(
      "i/update",
      {
        name: null,
        description: null,
        followedMessage: null,
        location: null,
        birthday: null,
        lang: null,
        isBot: false,
        isCat: false,
      },
      aliceToken,
    );
    expect(updated.status).toBe(200);
    expect(updated.body.name).toBeNull();
    expect(updated.body.description).toBeNull();
    expect(updated.body.location).toBeNull();
  });

  it("returns users/show with userIds in request order", async () => {
    const shown = await call<Array<{ id: string }>>("users/show", {
      userIds: [bob.id, alice.id],
    });
    expect(shown.status).toBe(200);
    expect(shown.body.map((user) => user.id)).toEqual([bob.id, alice.id]);
  });

  it("returns followers as Following objects", async () => {
    await call("following/create", { userId: alice.id }, bobToken);
    const followers = await call<
      Array<{ followerId: string; follower: { id: string } }>
    >("users/followers", { userId: alice.id });
    expect(followers.body).toHaveLength(1);
    expect(followers.body[0]?.followerId).toBe(bob.id);
    expect(followers.body[0]?.follower.id).toBe(bob.id);
  });
});

describe("audit regressions", () => {
  it("keeps localOnly and clamps reply visibility", async () => {
    const localOnly = await createNote(aliceToken, "local only", {
      localOnly: true,
    });
    const localShown = await call<MisskeyNote>("notes/show", {
      noteId: localOnly.id,
    });
    expect(
      (localShown.body as unknown as { localOnly: boolean }).localOnly,
    ).toBe(true);

    const parent = await createNote(aliceToken, "followers parent", {
      visibility: "followers",
    });
    await call("following/create", { userId: alice.id }, bobToken);
    const reply = await createNote(bobToken, "reply", {
      replyId: parent.id,
      visibility: "public",
    });
    expect(reply.visibility).toBe("followers");

    const renote = await call(
      "notes/create",
      { renoteId: parent.id },
      bobToken,
    );
    expect(renote.status).toBe(400);
    expect((renote.body as { error: { code: string } }).error.code).toBe(
      "CANNOT_RENOTE_DUE_TO_VISIBILITY",
    );
  });

  it("hides a boost after its target is deleted", async () => {
    const original = await createNote(aliceToken, "delete me");
    const renoted = await call<{ createdNote: MisskeyNote }>(
      "notes/create",
      { renoteId: original.id },
      bobToken,
    );
    await call("notes/delete", { noteId: original.id }, aliceToken);

    const timeline = await call<MisskeyNote[]>("notes/timeline", {}, bobToken);
    expect(timeline.body.map((note) => note.id)).not.toContain(
      renoted.body.createdNote.id,
    );
  });

  it("holds follows for locked accounts until they accept", async () => {
    await call("i/update", { isLocked: true }, aliceToken);
    const follow = await call(
      "following/create",
      { userId: alice.id },
      bobToken,
    );
    expect(follow.status).toBe(200);

    const relation = await call<
      Array<{ isFollowing: boolean; hasPendingFollowRequestFromYou: boolean }>
    >("users/relation", { userId: alice.id }, bobToken);
    expect(relation.body[0]?.isFollowing).toBe(false);
    expect(relation.body[0]?.hasPendingFollowRequestFromYou).toBe(true);

    const requests = await call<Array<{ followerId: string }>>(
      "following/requests/list",
      {},
      aliceToken,
    );
    expect(requests.body.map((item) => item.followerId)).toContain(bob.id);

    const accepted = await call(
      "following/requests/accept",
      { userId: bob.id },
      aliceToken,
    );
    expect(accepted.status).toBe(200);
    const after = await call<Array<{ isFollowing: boolean }>>(
      "users/relation",
      { userId: alice.id },
      bobToken,
    );
    expect(after.body[0]?.isFollowing).toBe(true);
  });

  it("stores viewer memos and exposes mediaProxy", async () => {
    const meta = await call<{ mediaProxy: string }>("meta");
    expect(meta.body.mediaProxy).toMatch(/\/proxy$/);

    await call(
      "users/update-memo",
      { userId: alice.id, memo: "remember" },
      bobToken,
    );
    const shown = await call<{ memo: string | null }>(
      "users/show",
      { userId: alice.id },
      bobToken,
    );
    expect(shown.body.memo).toBe("remember");
    const anonymous = await call<{ memo: string | null }>("users/show", {
      userId: alice.id,
    });
    expect(anonymous.body.memo).toBeNull();
  });
});

describe("P0 and instance metadata parity", () => {
  it("serves endpoints and server-info", async () => {
    const endpoints = await call<string[]>("endpoints");
    expect(endpoints.status).toBe(200);
    expect(endpoints.body).toContain("notes/create");
    expect(endpoints.body).toContain("server-info");

    const info = await call<{ machine: string; cpu: { cores: number } }>(
      "server-info",
    );
    expect(info.status).toBe(200);
    expect(info.body.machine).toBe("?");
    expect(info.body.cpu.cores).toBe(0);
  });

  it("returns cached NodeInfo metadata for a known instance", async () => {
    await seedRemotePost(env.DB, {
      username: "remote",
      domain: "meta.example",
      content: "hello",
    });
    await upsertInstanceMetadata(env.DB, {
      domain: "meta.example",
      software_name: "misskey",
      software_version: "2026.12.0",
      name: "Meta",
      description: "metadata",
      open_registrations: 1,
      users_count: 12,
      notes_count: 34,
      icon_url: "https://meta.example/icon.png",
      favicon_url: null,
      theme_color: "#86b300",
      maintainer_name: "admin",
      maintainer_email: "admin@meta.example",
      is_not_responding: 0,
      info_updated_at: new Date().toISOString(),
      latest_request_received_at: new Date().toISOString(),
    });

    const result = await call<
      Array<{
        host: string;
        softwareName: string;
        softwareVersion: string;
        openRegistrations: boolean;
        usersCount: number;
        iconUrl: string;
      }>
    >("federation/instances", { limit: 10, host: "meta.example" });
    expect(result.status).toBe(200);
    expect(result.body[0]).toMatchObject({
      host: "meta.example",
      softwareName: "misskey",
      softwareVersion: "2026.12.0",
      openRegistrations: true,
      usersCount: 12,
      iconUrl: "https://meta.example/icon.png",
    });
  });

  it("updates alsoKnownAs and rejects self", async () => {
    const updated = await call<{ alsoKnownAs: string[] }>(
      "i/update",
      { alsoKnownAs: ["@bob"] },
      aliceToken,
    );
    expect(updated.status).toBe(200);
    expect(updated.body.alsoKnownAs).toEqual([bob.id]);

    const self = await call(
      "i/update",
      { alsoKnownAs: ["@alice"] },
      aliceToken,
    );
    expect(self.status).toBe(400);
    expect((self.body as { error: { code: string } }).error.code).toBe(
      "FORBIDDEN_TO_SET_YOURSELF",
    );
  });
});

describe("federation instance follow counts", () => {
  it("counts following/followers and filters pub/sub state", async () => {
    const { actor: remote } = await seedRemotePost(env.DB, {
      username: "peer",
      domain: "peer.example",
      content: "hello",
    });
    const now = new Date().toISOString();
    await upsertFollow(env.DB, {
      id: crypto.randomUUID(),
      follower_id: alice.id,
      followee_id: remote.id,
      state: "accepted",
      uri: `https://example.test/follows/${crypto.randomUUID()}`,
      created_at: now,
      accepted_at: now,
    });
    await upsertFollow(env.DB, {
      id: crypto.randomUUID(),
      follower_id: remote.id,
      followee_id: alice.id,
      state: "accepted",
      uri: `https://peer.example/follows/${crypto.randomUUID()}`,
      created_at: now,
      accepted_at: now,
    });

    const all = await call<
      Array<{ host: string; followingCount: number; followersCount: number }>
    >("federation/instances", { host: "peer.example" });
    expect(all.body[0]).toMatchObject({
      host: "peer.example",
      followingCount: 1,
      followersCount: 1,
    });

    const subscribing = await call<Array<{ host: string }>>(
      "federation/instances",
      { host: "peer.example", subscribing: true },
    );
    expect(subscribing.body.map((instance) => instance.host)).toContain(
      "peer.example",
    );

    const publishing = await call<Array<{ host: string }>>(
      "federation/instances",
      { host: "peer.example", publishing: true },
    );
    expect(publishing.body.map((instance) => instance.host)).toContain(
      "peer.example",
    );

    const notFederating = await call<Array<{ host: string }>>(
      "federation/instances",
      { host: "peer.example", federating: false },
    );
    expect(notFederating.body).toEqual([]);
  });
});

describe("invite endpoints", () => {
  it("creates, limits, lists, and deletes invite codes", async () => {
    const before = await call<{ remaining: number }>(
      "invite/limit",
      {},
      aliceToken,
    );
    expect(before.body.remaining).toBe(10);

    const created = await call<{
      id: string;
      code: string;
      used: boolean;
      createdBy: { id: string } | null;
    }>("invite/create", {}, aliceToken);
    expect(created.status).toBe(200);
    expect(created.body.code).toMatch(/^[A-Z2-9]{13}$/);
    expect(created.body.used).toBe(false);
    expect(created.body.createdBy?.id).toBe(alice.id);

    const after = await call<{ remaining: number }>(
      "invite/limit",
      {},
      aliceToken,
    );
    expect(after.body.remaining).toBe(9);

    const list = await call<Array<{ id: string; code: string }>>(
      "invite/list",
      {},
      aliceToken,
    );
    expect(list.body.map((invite) => invite.id)).toContain(created.body.id);

    const deleted = await call(
      "invite/delete",
      { inviteId: created.body.id },
      aliceToken,
    );
    expect(deleted.status).toBe(204);

    const empty = await call<unknown[]>("invite/list", {}, aliceToken);
    expect(empty.body).toEqual([]);
  });

  it("refuses to delete a used invite", async () => {
    const created = await call<{ id: string }>("invite/create", {}, aliceToken);
    await env.DB.prepare(
      "UPDATE invitations SET used_at = ?, used_by_id = ? WHERE id = ?",
    )
      .bind(new Date().toISOString(), alice.id, created.body.id)
      .run();

    const response = await call(
      "invite/delete",
      { inviteId: created.body.id },
      aliceToken,
    );
    expect(response.status).toBe(400);
    expect((response.body as { error: { code: string } }).error.code).toBe(
      "CAN_NOT_DELETE_INVITE_CODE",
    );
  });
});

describe("mention notification visibility", () => {
  it("does not notify a non-follower mentioned in a followers-only note", async () => {
    const note = await createNote(aliceToken, "@bob followers-only secret", {
      visibility: "followers",
    });
    const notifications = await call<
      Array<{ type: string; note?: MisskeyNote }>
    >("i/notifications", { limit: 50 }, bobToken);
    expect(notifications.status).toBe(200);
    expect(
      notifications.body.some(
        (item) => item.type === "mention" && item.note?.id === note.id,
      ),
    ).toBe(false);
    const shown = await call("notes/show", { noteId: note.id }, bobToken);
    expect(shown.status).toBe(404);
  });

  it("notifies a follower mentioned in a followers-only note", async () => {
    const now = new Date().toISOString();
    await upsertFollow(env.DB, {
      id: crypto.randomUUID(),
      follower_id: bob.id,
      followee_id: alice.id,
      state: "accepted",
      uri: `http://localhost:8787/activities/${crypto.randomUUID()}`,
      created_at: now,
      accepted_at: now,
    });
    const note = await createNote(aliceToken, "@bob followers-only visible", {
      visibility: "followers",
    });
    const notifications = await call<
      Array<{ type: string; note?: MisskeyNote }>
    >("i/notifications", { limit: 50 }, bobToken);
    expect(
      notifications.body.some(
        (item) => item.type === "mention" && item.note?.id === note.id,
      ),
    ).toBe(true);
  });

  it("does not notify a mentioned user outside a direct note's audience", async () => {
    const note = await createNote(aliceToken, "hello @bob", {
      visibility: "specified",
      visibleUserIds: [alice.id],
    });
    const notifications = await call<
      Array<{ type: string; note?: MisskeyNote }>
    >("i/notifications", { limit: 50 }, bobToken);
    expect(
      notifications.body.some(
        (item) => item.type === "mention" && item.note?.id === note.id,
      ),
    ).toBe(false);
  });

  it("filters stale mention notifications for a note the viewer cannot see", async () => {
    const note = await createNote(aliceToken, "@bob stale mention", {
      visibility: "followers",
    });
    await createNotification(env, {
      id: crypto.randomUUID(),
      userId: bob.id,
      actorId: alice.id,
      type: "mention",
      postId: note.id,
      createdAt: new Date().toISOString(),
    });
    const notifications = await call<
      Array<{ type: string; note?: MisskeyNote }>
    >("i/notifications", { limit: 50 }, bobToken);
    expect(
      notifications.body.some(
        (item) => item.type === "mention" && item.note?.id === note.id,
      ),
    ).toBe(false);
  });
});

describe("remote user refresh", () => {
  it("requires a credential", async () => {
    const response = await call<{ error?: { code?: string } }>(
      "federation/update-remote-user",
      { userId: bob.id },
    );
    expect(response.status).toBe(401);
    expect(response.body.error?.code).toBe("CREDENTIAL_REQUIRED");
  });

  it("returns NO_SUCH_USER for an unknown remote ID", async () => {
    const response = await call<{ error?: { code?: string } }>(
      "federation/update-remote-user",
      { userId: "01MA0000000000000000000000" },
      aliceToken,
    );
    expect(response.status).toBe(404);
    expect(response.body.error?.code).toBe("NO_SUCH_USER");
  });

  it("rejects local users because only remote users can be refreshed", async () => {
    const now = new Date().toISOString();
    const remote = await upsertRemoteActor(env.DB, {
      id: "remote-refresh-user",
      preferred_username: "remote_refresh",
      domain: "remote.test",
      uri: "https://remote.test/users/remote_refresh",
      inbox_url: "https://remote.test/users/remote_refresh/inbox",
      created_at: now,
      updated_at: now,
    });
    expect(remote.domain).toBe("remote.test");

    const local = await call<{ error?: { code?: string } }>(
      "federation/update-remote-user",
      { userId: alice.id },
      aliceToken,
    );
    expect(local.status).toBe(400);
    expect(local.body.error?.code).toBe("INVALID_PARAM");
  });
});
