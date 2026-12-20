import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { app } from "../../src/app.ts";
import type { ActorRecord } from "../../src/db/tables/actors.ts";
import type { UserRecord } from "../../src/db/tables/users.ts";
import { createNotification } from "../../src/domain/notifications.ts";
import {
  resetDb,
  seedAccessToken,
  seedLocalActor,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";

/**
 * M3/M4 Mastodon API: read endpoints that need a viewer, and the write
 * endpoints that create local state.
 */

async function request(path: string, init: RequestInit = {}) {
  return await app.request(path, init, env);
}

function bearer(token: string): HeadersInit {
  return { authorization: `Bearer ${token}` };
}

function jsonInit(body: unknown, token?: string): RequestInit {
  const headers = new Headers({ "content-type": "application/json" });
  if (token != null) headers.set("authorization", `Bearer ${token}`);
  return { method: "POST", headers, body: JSON.stringify(body) };
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

interface Status {
  id: string;
  content: string;
  visibility: string;
  account: { id: string; username: string };
  favourites_count: number;
  reblogs_count: number;
  replies_count: number;
  favourited: boolean;
  reblogged: boolean;
  bookmarked: boolean;
  reblog: Status | null;
}

async function createStatus(
  token: string,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<Status> {
  const response = await request(
    "/api/v1/statuses",
    jsonInit({ status, ...extra }, token),
  );
  expect(response.status).toBe(200);
  return await json<Status>(response);
}

let alice: UserRecord;
let bob: UserRecord;
let bobActor: ActorRecord;
let aliceToken: string;
let bobToken: string;

beforeEach(async () => {
  await resetDb(env.DB);
  alice = await seedUser(env.DB, { username: "alice", displayName: "Alice" });
  bob = await seedUser(env.DB, { username: "bob", displayName: "Bob" });
  await seedLocalActor(env.DB, alice, TEST_ORIGIN);
  bobActor = await seedLocalActor(env.DB, bob, TEST_ORIGIN);
  aliceToken = await seedAccessToken(env.DB, alice.id);
  bobToken = await seedAccessToken(env.DB, bob.id);
});

describe("POST /api/v1/statuses", () => {
  it("creates a status and renders it in the home timeline", async () => {
    const status = await createStatus(aliceToken, "hello #fediverse");
    expect(status.content).toBe("<p>hello #fediverse</p>");
    expect(status.account.username).toBe("alice");

    const home = await json<Status[]>(
      await request("/api/v1/timelines/home", { headers: bearer(aliceToken) }),
    );
    expect(home.map((item) => item.id)).toContain(status.id);
  });

  it("indexes hashtags for the tag timeline", async () => {
    const status = await createStatus(aliceToken, "tagged #Fediverse");
    const tagged = await json<Status[]>(
      await request("/api/v1/timelines/tag/fediverse"),
    );
    expect(tagged.map((item) => item.id)).toContain(status.id);
  });

  it("requires the write scope", async () => {
    const readOnly = await seedAccessToken(env.DB, alice.id, "read");
    const response = await request(
      "/api/v1/statuses",
      jsonInit({ status: "nope" }, readOnly),
    );
    expect(response.status).toBe(403);
  });

  it("rejects an unauthenticated request", async () => {
    const response = await request(
      "/api/v1/statuses",
      jsonInit({ status: "x" }),
    );
    expect(response.status).toBe(401);
  });
});

describe("status interactions", () => {
  it("favourites, lists, and unfavourites", async () => {
    const status = await createStatus(bobToken, "favourite me");
    const favourite = await json<Status>(
      await request(`/api/v1/statuses/${status.id}/favourite`, {
        method: "POST",
        headers: bearer(aliceToken),
      }),
    );
    expect(favourite.favourited).toBe(true);
    expect(favourite.favourites_count).toBe(1);

    const favourites = await json<Status[]>(
      await request("/api/v1/favourites", { headers: bearer(aliceToken) }),
    );
    expect(favourites.map((item) => item.id)).toContain(status.id);

    const author = await json<Status>(
      await request(`/api/v1/statuses/${status.id}`),
    );
    expect(author.favourites_count).toBe(1);

    const undone = await json<Status>(
      await request(`/api/v1/statuses/${status.id}/unfavourite`, {
        method: "POST",
        headers: bearer(aliceToken),
      }),
    );
    expect(undone.favourited).toBe(false);
    expect(undone.favourites_count).toBe(0);
  });

  it("boosts into the follower timeline", async () => {
    const original = await createStatus(bobToken, "boost me");
    await request(`/api/v1/accounts/${bob.id}/follow`, {
      method: "POST",
      headers: bearer(aliceToken),
    });

    const boosted = await json<Status>(
      await request(`/api/v1/statuses/${original.id}/reblog`, {
        method: "POST",
        headers: bearer(aliceToken),
      }),
    );
    expect(boosted.reblogged).toBe(true);

    const home = await json<Status[]>(
      await request("/api/v1/timelines/home", { headers: bearer(aliceToken) }),
    );
    const reblog = home.find((item) => item.reblog?.id === original.id);
    expect(reblog?.account.username).toBe("alice");
  });

  it("bookmarks privately", async () => {
    const status = await createStatus(bobToken, "bookmark me");
    const marked = await json<Status>(
      await request(`/api/v1/statuses/${status.id}/bookmark`, {
        method: "POST",
        headers: bearer(aliceToken),
      }),
    );
    expect(marked.bookmarked).toBe(true);

    const bookmarks = await json<Status[]>(
      await request("/api/v1/bookmarks", { headers: bearer(aliceToken) }),
    );
    expect(bookmarks.map((item) => item.id)).toContain(status.id);

    const hidden = await json<Status[]>(
      await request("/api/v1/bookmarks", { headers: bearer(bobToken) }),
    );
    expect(hidden).toEqual([]);
  });

  it("returns reply context", async () => {
    const parent = await createStatus(aliceToken, "parent");
    const reply = await createStatus(bobToken, "child", {
      in_reply_to_id: parent.id,
    });

    const context = await json<{ ancestors: Status[]; descendants: Status[] }>(
      await request(`/api/v1/statuses/${parent.id}/context`),
    );
    expect(context.descendants.map((item) => item.id)).toContain(reply.id);

    const childContext = await json<{
      ancestors: Status[];
      descendants: Status[];
    }>(await request(`/api/v1/statuses/${reply.id}/context`));
    expect(childContext.ancestors.map((item) => item.id)).toContain(parent.id);
  });

  it("edits and deletes an owned status", async () => {
    const status = await createStatus(aliceToken, "before");
    const edited = await json<Status>(
      await request(`/api/v1/statuses/${status.id}`, {
        method: "PUT",
        headers: (() => {
          const headers = new Headers(bearer(aliceToken));
          headers.set("content-type", "application/json");
          return headers;
        })(),
        body: JSON.stringify({ status: "after" }),
      }),
    );
    expect(edited.content).toBe("<p>after</p>");

    const deleted = await request(`/api/v1/statuses/${status.id}`, {
      method: "DELETE",
      headers: bearer(aliceToken),
    });
    expect(deleted.status).toBe(200);
    const gone = await request(`/api/v1/statuses/${status.id}`);
    expect(gone.status).toBe(404);
  });
});

describe("relationships and notifications", () => {
  it("follows, reports the relationship, and unfollows", async () => {
    const followed = await json<{ following: boolean }>(
      await request(`/api/v1/accounts/${bob.id}/follow`, {
        method: "POST",
        headers: bearer(aliceToken),
      }),
    );
    expect(followed.following).toBe(true);

    const relationships = await json<Array<{ id: string; following: boolean }>>(
      await request(`/api/v1/accounts/relationships?id[]=${bob.id}`, {
        headers: bearer(aliceToken),
      }),
    );
    expect(relationships[0]?.following).toBe(true);

    const unfollowed = await json<{ following: boolean }>(
      await request(`/api/v1/accounts/${bob.id}/unfollow`, {
        method: "POST",
        headers: bearer(aliceToken),
      }),
    );
    expect(unfollowed.following).toBe(false);
  });

  it("creates favourite and follow notifications for the target", async () => {
    const status = await createStatus(aliceToken, "notify me");
    await request(`/api/v1/statuses/${status.id}/favourite`, {
      method: "POST",
      headers: bearer(bobToken),
    });
    await request(`/api/v1/accounts/${alice.id}/follow`, {
      method: "POST",
      headers: bearer(bobToken),
    });

    const notifications = await json<
      Array<{
        type: string;
        account: { username: string };
        status: Status | null;
      }>
    >(await request("/api/v1/notifications", { headers: bearer(aliceToken) }));
    expect(notifications.map((item) => item.type).sort()).toEqual([
      "favourite",
      "follow",
    ]);
    expect(notifications[0]?.account.username).toBe("bob");

    const unread = await json<{ count: number }>(
      await request("/api/v1/notifications/unread_count", {
        headers: bearer(aliceToken),
      }),
    );
    expect(unread.count).toBe(2);

    await request("/api/v1/notifications/clear", {
      method: "POST",
      headers: bearer(aliceToken),
    });
    expect(
      await json<Array<unknown>>(
        await request("/api/v1/notifications", { headers: bearer(aliceToken) }),
      ),
    ).toEqual([]);
  });

  it("maps notification types and filters for Mastodon clients", async () => {
    const status = await createStatus(aliceToken, "notification target");
    const types = [
      "mention",
      "reply",
      "quote",
      "reaction",
      "favourite",
      "reblog",
      "follow",
      "receiveFollowRequest",
      "followRequestAccepted",
    ] as const;
    for (const type of types) {
      await createNotification(env, {
        id: crypto.randomUUID(),
        userId: alice.id,
        actorId: bobActor.id,
        type,
        postId:
          type === "follow" ||
          type === "receiveFollowRequest" ||
          type === "followRequestAccepted"
            ? null
            : status.id,
        ...(type === "reaction" ? { reaction: "🎉" } : {}),
        createdAt: new Date().toISOString(),
      });
    }

    interface MastodonNotification {
      id: string;
      type: string;
      account: { username: string };
      status: { id: string } | null;
    }
    const list = async (query = "") =>
      await json<MastodonNotification[]>(
        await request(`/api/v1/notifications${query}`, {
          headers: bearer(aliceToken),
        }),
      );

    const all = await list();
    expect(all.map((item) => item.type).sort()).toEqual([
      "favourite",
      "favourite",
      "follow",
      "follow_request",
      "mention",
      "mention",
      "mention",
      "reblog",
    ]);
    expect(all.every((item) => item.account.username === "bob")).toBe(true);

    const mentions = await list("?types[]=mention");
    expect(mentions).toHaveLength(3);
    expect(mentions.every((item) => item.type === "mention")).toBe(true);

    const favourites = await list("?types[]=favourite");
    expect(favourites).toHaveLength(2);
    expect(favourites.every((item) => item.type === "favourite")).toBe(true);

    const followRequests = await list("?types[]=follow_request");
    expect(followRequests).toHaveLength(1);
    expect(followRequests[0]?.status).toBeNull();

    expect(await list("?types[]=bogus")).toEqual([]);

    const unread = await json<{ count: number }>(
      await request("/api/v1/notifications/unread_count", {
        headers: bearer(aliceToken),
      }),
    );
    // followRequestAccepted has no Mastodon representation and is excluded.
    expect(unread.count).toBe(8);
  });
});

describe("markers", () => {
  it("stores per-timeline read positions", async () => {
    const status = await createStatus(aliceToken, "read marker");
    const saved = await json<Record<string, { last_read_id: string }>>(
      await request(
        "/api/v1/markers",
        jsonInit({ home: { last_read_id: status.id } }, aliceToken),
      ),
    );
    expect(saved.home?.last_read_id).toBe(status.id);

    const listed = await json<Record<string, { last_read_id: string }>>(
      await request("/api/v1/markers?timeline[]=home", {
        headers: bearer(aliceToken),
      }),
    );
    expect(listed.home?.last_read_id).toBe(status.id);
  });
});

describe("status visibility", () => {
  it("shows followers-only statuses to followers", async () => {
    const status = await createStatus(aliceToken, "followers only", {
      visibility: "followers",
    });

    expect((await request(`/api/v1/statuses/${status.id}`)).status).toBe(404);
    expect(
      (
        await request(`/api/v1/statuses/${status.id}`, {
          headers: bearer(bobToken),
        })
      ).status,
    ).toBe(404);

    await request(`/api/v1/accounts/${alice.id}/follow`, {
      method: "POST",
      headers: bearer(bobToken),
    });

    const seen = await request(`/api/v1/statuses/${status.id}`, {
      headers: bearer(bobToken),
    });
    expect(seen.status).toBe(200);
  });
});

describe("security: visibility and scopes", () => {
  it("maps Mastodon private to followers and back", async () => {
    const status = await createStatus(aliceToken, "private post", {
      visibility: "private",
    });
    expect(status.visibility).toBe("private");
    expect((await request(`/api/v1/statuses/${status.id}`)).status).toBe(404);
  });

  it("rejects an unknown visibility", async () => {
    const response = await request(
      "/api/v1/statuses",
      jsonInit({ status: "x", visibility: "bogus" }, aliceToken),
    );
    expect(response.status).toBe(422);
  });

  it("refuses to boost or favourite an invisible status", async () => {
    const status = await createStatus(aliceToken, "secret", {
      visibility: "private",
    });
    for (const action of ["reblog", "favourite", "bookmark"]) {
      const response = await request(
        `/api/v1/statuses/${status.id}/${action}`,
        {
          method: "POST",
          headers: bearer(bobToken),
        },
      );
      expect(response.status).toBe(404);
    }
  });

  it("does not leak a boost of an invisible status", async () => {
    const carol = await seedUser(env.DB, { username: "carol" });
    await seedLocalActor(env.DB, carol);
    const carolToken = await seedAccessToken(env.DB, carol.id);

    const status = await createStatus(aliceToken, "secret", {
      visibility: "private",
    });
    await request(`/api/v1/accounts/${alice.id}/follow`, {
      method: "POST",
      headers: bearer(bobToken),
    });
    const boosted = await request(`/api/v1/statuses/${status.id}/reblog`, {
      method: "POST",
      headers: bearer(bobToken),
    });
    expect(boosted.status).toBe(200);

    await request(`/api/v1/accounts/${bob.id}/follow`, {
      method: "POST",
      headers: bearer(carolToken),
    });
    const home = await json<Status[]>(
      await request("/api/v1/timelines/home", {
        headers: bearer(carolToken),
      }),
    );
    expect(home.some((item) => item.reblog?.id === status.id)).toBe(false);
  });

  it("rejects a reply to an invisible parent and inherits visibility", async () => {
    const status = await createStatus(aliceToken, "parent", {
      visibility: "private",
    });
    const rejected = await request(
      "/api/v1/statuses",
      jsonInit({ status: "reply", in_reply_to_id: status.id }, bobToken),
    );
    expect(rejected.status).toBe(404);

    await request(`/api/v1/accounts/${alice.id}/follow`, {
      method: "POST",
      headers: bearer(bobToken),
    });
    const reply = await createStatus(bobToken, "reply", {
      in_reply_to_id: status.id,
    });
    expect(reply.visibility).toBe("private");
  });

  it("excludes unlisted statuses from the public timeline", async () => {
    const status = await createStatus(aliceToken, "unlisted", {
      visibility: "unlisted",
    });
    const publicTimeline = await json<Status[]>(
      await request("/api/v1/timelines/public"),
    );
    expect(publicTimeline.map((item) => item.id)).not.toContain(status.id);
  });

  it("honours the follow scope and protects notification writes", async () => {
    const followOnly = await seedAccessToken(env.DB, bob.id, "follow");
    const followed = await request(`/api/v1/accounts/${alice.id}/follow`, {
      method: "POST",
      headers: bearer(followOnly),
    });
    expect(followed.status).toBe(200);

    const readOnly = await seedAccessToken(env.DB, bob.id, "read");
    const cleared = await request("/api/v1/notifications/clear", {
      method: "POST",
      headers: bearer(readOnly),
    });
    expect(cleared.status).toBe(403);
  });
});

describe("correctness: threads, edits, boosts, notifications", () => {
  it("returns the whole descendant tree in context", async () => {
    const root = await createStatus(aliceToken, "root");
    const child = await createStatus(bobToken, "child", {
      in_reply_to_id: root.id,
    });
    const grandchild = await createStatus(aliceToken, "grandchild", {
      in_reply_to_id: child.id,
    });

    const context = await json<{ descendants: Status[] }>(
      await request(`/api/v1/statuses/${root.id}/context`),
    );
    expect(context.descendants.map((item) => item.id)).toEqual([
      child.id,
      grandchild.id,
    ]);
  });

  it("keeps omitted fields on PUT and clears explicit empty ones", async () => {
    const status = await createStatus(aliceToken, "body", {
      spoiler_text: "cw",
      sensitive: true,
    });
    const edited = await request(`/api/v1/statuses/${status.id}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${aliceToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "new body" }),
    });
    const kept = await json<
      Status & { spoiler_text: string; sensitive: boolean }
    >(edited);
    expect(kept.spoiler_text).toBe("cw");
    expect(kept.sensitive).toBe(true);

    const cleared = await json<Status & { spoiler_text: string }>(
      await request(`/api/v1/statuses/${status.id}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${aliceToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ status: "new body", spoiler_text: "" }),
      }),
    );
    expect(cleared.spoiler_text).toBe("");
  });

  it("reports the parent author in in_reply_to_account_id", async () => {
    const parent = await createStatus(aliceToken, "parent");
    const reply = await createStatus(bobToken, "reply", {
      in_reply_to_id: parent.id,
    });
    const fetched = await json<Status & { in_reply_to_account_id: string }>(
      await request(`/api/v1/statuses/${reply.id}`),
    );
    expect(fetched.in_reply_to_account_id).toBe(alice.id);
  });

  it("serves a boost wrapper by its own id", async () => {
    const original = await createStatus(aliceToken, "boost me");
    const boost = await json<Status>(
      await request(`/api/v1/statuses/${original.id}/reblog`, {
        method: "POST",
        headers: bearer(bobToken),
      }),
    );
    expect(boost.id).not.toBe(original.id);

    const fetched = await json<Status>(
      await request(`/api/v1/statuses/${boost.id}`),
    );
    expect(fetched.reblog?.id).toBe(original.id);
    expect(fetched.account.id).toBe(bob.id);
  });

  it("filters notifications by type and pages from min_id", async () => {
    const status = await createStatus(aliceToken, "notify");
    const first = await json<Array<{ id: string }>>(
      await request("/api/v1/notifications", { headers: bearer(aliceToken) }),
    );
    expect(first).toHaveLength(0);

    await request(`/api/v1/statuses/${status.id}/favourite`, {
      method: "POST",
      headers: bearer(bobToken),
    });
    const favourites = await json<Array<{ type: string }>>(
      await request("/api/v1/notifications?types[]=favourite", {
        headers: bearer(aliceToken),
      }),
    );
    expect(favourites.map((item) => item.type)).toEqual(["favourite"]);

    const all = await json<Array<{ id: string }>>(
      await request("/api/v1/notifications", { headers: bearer(aliceToken) }),
    );
    await request(`/api/v1/statuses/${status.id}/reblog`, {
      method: "POST",
      headers: bearer(bobToken),
    });
    const newer = await json<Array<{ id: string }>>(
      await request(`/api/v1/notifications?min_id=${all[0]!.id}`, {
        headers: bearer(aliceToken),
      }),
    );
    expect(newer).toHaveLength(1);
    expect(newer[0]!.id > all[0]!.id).toBe(true);
  });

  it("includes source on verify_credentials", async () => {
    const account = await json<{
      source: { privacy: string; note: string };
    }>(
      await request("/api/v1/accounts/verify_credentials", {
        headers: bearer(aliceToken),
      }),
    );
    expect(account.source.privacy).toBe("public");
    expect(account.source.note).toBe("");
  });
});
