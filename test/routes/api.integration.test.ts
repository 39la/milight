import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { app } from "../../src/app.ts";
import type { UserRecord } from "../../src/db/users.ts";
import { createLocalPost, type Visibility } from "../../src/domain/posts.ts";
import type { Env } from "../../src/env.ts";
import {
  resetDb,
  seedRemotePost,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";

interface AdminNote {
  id: string;
  uri: string;
  content_html: string;
  visibility: string;
  actor: { id: string; username: string };
}

interface MastodonAccount {
  id: string;
  username: string;
  acct: string;
}

interface MastodonStatus {
  id: string;
  content: string;
  visibility: string;
  account: MastodonAccount;
}

interface MisskeyUser {
  id: string;
  username: string;
}

interface MisskeyNote {
  id: string;
  text: string;
  visibility: string;
  user: MisskeyUser;
}

async function request(
  path: string,
  init: RequestInit = {},
  customEnv: Env = env,
): Promise<Response> {
  return await app.request(path, init, customEnv);
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

let alice: UserRecord;

async function createNote(body: {
  content: string;
  visibility?: Visibility;
}): Promise<AdminNote> {
  const created = await createLocalPost(env.DB, alice, TEST_ORIGIN, body);
  if (!created.ok) throw new Error(created.reason);
  const { post } = created;
  return {
    id: post.id,
    uri: post.uri,
    content_html: post.content_html,
    visibility: post.visibility,
    actor: { id: alice.id, username: alice.username },
  };
}

beforeEach(async () => {
  await resetDb(env.DB);
  alice = await seedUser(env.DB, { username: "alice", displayName: "Alice" });
});

describe("L2-01 passkey registration", () => {
  it("refuses registration when it is closed", async () => {
    const closed: Env = { ...env, OPEN_REGISTRATIONS: "false" };
    const response = await request(
      "/login/register/options",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "bob" }),
      },
      closed,
    );
    expect(response.status).toBe(403);
  });

  it("reports a missing USER_KEK when creating an account", async () => {
    const noKek: Env = {
      DB: env.DB,
      OAUTH_KV: env.OAUTH_KV,
      QUEUE: env.QUEUE,
      STREAMING: env.STREAMING,
      MEDIA: env.MEDIA,
      INSTANCE_ORIGIN: env.INSTANCE_ORIGIN,
      OPEN_REGISTRATIONS: "true",
    };
    const response = await request(
      "/login/register/options",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "bob" }),
      },
      noKek,
    );
    expect(response.status).toBe(503);
  });
});

describe("L2-02 registration validation", () => {
  it("rejects an invalid username", async () => {
    const response = await request("/login/register/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "Alice!" }),
    });
    expect(response.status).toBe(400);
  });
});

describe("L2-03 note creation", () => {
  it("creates a local note", async () => {
    const note = await createNote({ content: "hello <world>" });
    expect(note.uri).toBe(`${TEST_ORIGIN}/users/alice/statuses/${note.id}`);
    expect(note.content_html).toBe("<p>hello &lt;world&gt;</p>");
    expect(note.visibility).toBe("public");
    expect(note.actor.username).toBe("alice");
  });
});

describe("L2-04 Mastodon status", () => {
  it("returns the same note as the admin API", async () => {
    const note = await createNote({ content: "hello" });
    const response = await request(`/api/v1/statuses/${note.id}`);
    expect(response.status).toBe(200);

    const status = await json<MastodonStatus>(response);
    expect(status.id).toBe(note.id);
    expect(status.content).toBe(note.content_html);
    expect(status.visibility).toBe("public");
    expect(status.account.username).toBe("alice");
    expect(status.account.id).toBe(note.actor.id);
  });
});

describe("L2-05 Mastodon public timeline", () => {
  it("includes the created note", async () => {
    const note = await createNote({ content: "timeline" });
    const timeline = await json<MastodonStatus[]>(
      await request("/api/v1/timelines/public"),
    );
    expect(timeline.map((status) => status.id)).toContain(note.id);
  });
});

describe("L2-06 local timeline filtering", () => {
  it("excludes remote posts only when local=true", async () => {
    const local = await createNote({ content: "local" });
    const remote = await seedRemotePost(env.DB, {
      username: "bob",
      domain: "remote.example",
      content: "remote",
    });

    const all = await json<MastodonStatus[]>(
      await request("/api/v1/timelines/public"),
    );
    const localOnly = await json<MastodonStatus[]>(
      await request("/api/v1/timelines/public?local=true"),
    );

    const allIds = all.map((status) => status.id);
    const localIds = localOnly.map((status) => status.id);
    expect(allIds).toContain(local.id);
    expect(allIds).toContain(remote.post.id);
    expect(localIds).toContain(local.id);
    expect(localIds).not.toContain(remote.post.id);

    const misskeyGlobal = await json<MisskeyNote[]>(
      await request("/api/notes/global-timeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 40 }),
      }),
    );
    const misskeyLocal = await json<MisskeyNote[]>(
      await request("/api/notes/local-timeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 40 }),
      }),
    );
    const globalIds = misskeyGlobal.map((note) => note.id);
    const misskeyLocalIds = misskeyLocal.map((note) => note.id);
    expect(globalIds).toContain(local.id);
    expect(globalIds).toContain(remote.post.id);
    expect(misskeyLocalIds).toContain(local.id);
    expect(misskeyLocalIds).not.toContain(remote.post.id);
  });
});

describe("L2-07 Misskey note", () => {
  it("returns the same note as the Mastodon facade", async () => {
    const note = await createNote({ content: "misskey" });
    const response = await request("/api/notes/show", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ noteId: note.id }),
    });
    expect(response.status).toBe(200);

    const body = await json<MisskeyNote>(response);
    expect(body.id).toBe(note.id);
    expect(body.text).toBe("misskey");
    expect(body.visibility).toBe("public");
    expect(body.user.username).toBe("alice");
  });
});

describe("L2-08 Misskey local timeline", () => {
  it("includes the created note", async () => {
    const note = await createNote({ content: "local timeline" });
    const timeline = await json<MisskeyNote[]>(
      await request("/api/notes/local-timeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 10 }),
      }),
    );
    expect(timeline.map((entry) => entry.id)).toContain(note.id);
  });
});

describe("L2-09 account lookup", () => {
  it("returns the same actor through both facades", async () => {
    await createNote({ content: "account" });

    const mastodon = await json<MastodonAccount>(
      await request(`/api/v1/accounts/${alice.id}`),
    );
    expect(mastodon.id).toBe(alice.id);
    expect(mastodon.username).toBe("alice");
    expect(mastodon.acct).toBe("alice");

    const misskey = await json<MisskeyUser>(
      await request("/api/users/show", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userId: alice.id }),
      }),
    );
    expect(misskey.id).toBe(alice.id);
    expect(misskey.username).toBe("alice");
  });
});

describe("L2-10 non-public visibility", () => {
  it("hides followers-only and direct notes", async () => {
    const followers = await createNote({
      content: "followers",
      visibility: "followers",
    });
    const direct = await createNote({
      content: "direct",
      visibility: "direct",
    });

    for (const note of [followers, direct]) {
      expect((await request(`/api/v1/statuses/${note.id}`)).status).toBe(404);
      const misskey = await request("/api/notes/show", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ noteId: note.id }),
      });
      expect(misskey.status).toBe(404);
    }

    const timeline = await json<MastodonStatus[]>(
      await request("/api/v1/timelines/public"),
    );
    const ids = timeline.map((status) => status.id);
    expect(ids).not.toContain(followers.id);
    expect(ids).not.toContain(direct.id);
  });
});

describe("L2-11 pagination", () => {
  it("pages by id without duplicates or gaps", async () => {
    const notes: AdminNote[] = [];
    for (let index = 0; index < 5; index++) {
      notes.push(await createNote({ content: `page ${index}` }));
    }

    const all = await json<MastodonStatus[]>(
      await request("/api/v1/timelines/public?limit=40"),
    );
    const ids = all
      .map((status) => status.id)
      .filter((id) => notes.some((note) => note.id === id))
      .sort((left, right) => (left < right ? 1 : -1));

    const first = await json<MastodonStatus[]>(
      await request("/api/v1/timelines/public?limit=2"),
    );
    expect(first.map((status) => status.id)).toEqual(ids.slice(0, 2));

    const cursor = first.at(-1)?.id;
    expect(cursor).toBeDefined();
    const second = await json<MastodonStatus[]>(
      await request(`/api/v1/timelines/public?limit=2&max_id=${cursor}`),
    );
    expect(second.map((status) => status.id)).toEqual(ids.slice(2, 4));
    expect(
      second.some((status) => first.some((item) => item.id === status.id)),
    ).toBe(false);

    const oldest = ids.at(-1);
    expect(oldest).toBeDefined();
    const since = await json<MastodonStatus[]>(
      await request(`/api/v1/timelines/public?limit=40&since_id=${oldest}`),
    );
    expect(since.map((status) => status.id)).toEqual(ids.slice(0, -1));

    const misskeyFirst = await json<MisskeyNote[]>(
      await request("/api/notes/local-timeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 2 }),
      }),
    );
    expect(misskeyFirst.map((note) => note.id)).toEqual(ids.slice(0, 2));

    const untilId = misskeyFirst.at(-1)?.id;
    expect(untilId).toBeDefined();
    const misskeySecond = await json<MisskeyNote[]>(
      await request("/api/notes/local-timeline", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 2, untilId }),
      }),
    );
    expect(misskeySecond.map((note) => note.id)).toEqual(ids.slice(2, 4));
  });
});

describe("L2-12 unknown API paths", () => {
  it("stays in the JSON API namespaces", async () => {
    const misskey = await request("/api/does-not-exist", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(misskey.status).toBe(404);
    expect((await json<{ error: { code: string } }>(misskey)).error.code).toBe(
      "NO_SUCH_ENDPOINT",
    );

    const mastodon = await request("/api/v1/does-not-exist");
    expect(mastodon.status).toBe(404);
    expect(await json(mastodon)).toEqual({ error: "not found" });

    const root = await request("/api");
    expect(root.status).toBe(404);
    expect((await json<{ error: { code: string } }>(root)).error.code).toBe(
      "NO_SUCH_ENDPOINT",
    );
  });
});

describe("L2-16 HTML profile", () => {
  it("renders the user page with the canonical handle", async () => {
    const response = await request("/@alice", {
      headers: { accept: "text/html" },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("@alice@localhost:8787");
  });
});

describe("L2-14 NodeInfo 2.0", () => {
  it("reports real user and post counts", async () => {
    await createNote({ content: "one" });
    await createNote({ content: "two" });

    const response = await request("/nodeinfo/2.0");
    expect(response.status).toBe(200);
    const body = await json<{
      version: string;
      usage: { users: { total: number }; localPosts: number };
    }>(response);
    expect(body.version).toBe("2.0");
    expect(body.usage.users.total).toBe(1);
    expect(body.usage.localPosts).toBe(2);
  });
});

describe("L2-15 error envelopes", () => {
  it("returns the admin shape and a request id for invalid JSON", async () => {
    const response = await request("/login/register/options", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(response.status).toBe(400);
    expect(await json(response)).toEqual({
      error: "Malformed JSON in request body",
    });
    expect(response.headers.get("x-request-id")).toBeTruthy();
  });

  it("shares the request id with the Misskey error id", async () => {
    const response = await request("/api/does-not-exist", { method: "POST" });
    expect(response.status).toBe(404);
    const requestId = response.headers.get("x-request-id");
    const body = await json<{ error: { code: string; id: string } }>(response);
    expect(body.error.code).toBe("NO_SUCH_ENDPOINT");
    expect(body.error.id).toBe(requestId);
  });

  it("uses the fixed Misskey id for authentication failures", async () => {
    const response = await request("/api/i", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ i: "invalid-token" }),
    });
    expect(response.status).toBe(401);
    const body = await json<{
      error: { code: string; id: string; requestId: string };
    }>(response);
    expect(body.error.code).toBe("AUTHENTICATION_REQUIRED");
    expect(body.error.id).toBe("b0a7f5f8-dc2f-4171-b91f-de88ad238e14");
    expect(body.error.requestId).toBe(response.headers.get("x-request-id"));
  });

  it("tags successful responses too", async () => {
    const mastodon = await request("/api/v1/instance");
    expect(mastodon.status).toBe(200);
    expect(mastodon.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);

    const misskey = await request("/api/meta");
    expect(misskey.status).toBe(200);
    expect(misskey.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("masks internal errors but keeps the admin envelope", async () => {
    const brokenDb = {
      prepare() {
        throw new Error("database is down");
      },
    } as unknown as D1Database;
    const brokenEnv: Env = { ...env, DB: brokenDb };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const response = await request(
        "/login/register/options",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: "alice" }),
        },
        brokenEnv,
      );
      expect(response.status).toBe(500);
      expect(await json(response)).toEqual({ error: "internal server error" });
      expect(response.headers.get("x-request-id")).toBeTruthy();
    } finally {
      spy.mockRestore();
    }
  });
});
