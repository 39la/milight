import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { ulid } from "ulid";

import { app } from "../../src/app.ts";
import type { Env } from "../../src/env.ts";
import { addAnnounce } from "../../src/db/tables/announces.ts";
import { insertNotification } from "../../src/db/tables/notifications.ts";
import { insertPost } from "../../src/db/tables/posts.ts";
import {
  resetDb,
  seedAccessToken,
  seedLocalActor,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";
import { instrumentDb, type DbMetrics } from "../helpers/db-metrics.ts";

/**
 * Query budgets for the hot loops.
 *
 * D1 charges and waits per round trip, so the assertion is on `requests`
 * (a batch counts once), not on the number of SQL statements. The timeline
 * test also asserts that the count does not grow with the number of posts,
 * which is the N+1 regression guard.
 */

async function timelineRequestCount(posts: number): Promise<DbMetrics> {
  const user = await seedUser(env.DB, { username: `budget_${ulid()}` });
  const actor = await seedLocalActor(env.DB, user);
  const token = await seedAccessToken(env.DB, user.id);
  const now = new Date().toISOString();
  for (let index = 0; index < posts; index++) {
    const id = ulid();
    const uri = `${TEST_ORIGIN}/users/${user.username}/statuses/${id}`;
    await insertPost(env.DB, {
      id,
      actor_id: actor.id,
      uri,
      url: uri,
      type: "Note",
      content_html: "<p>budget</p>",
      content_source: "budget",
      summary: null,
      sensitive: 0,
      visibility: "public",
      language: null,
      published_at: now,
      in_reply_to_uri: null,
      raw_json: null,
      is_local: 1,
      created_at: now,
      updated_at: now,
    });
  }

  const instrumented = instrumentDb(env.DB);
  instrumented.metrics.reset();
  const response = await app.request(
    `${TEST_ORIGIN}/api/notes/timeline`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ i: token, limit: 20 }),
    },
    { ...env, DB: instrumented.db } as Env,
  );
  expect(response.status).toBe(200);
  return instrumented.metrics;
}

/** POSTs a JSON body and returns the response plus the D1 calls it made. */
async function postJson(
  pathname: string,
  body: Record<string, unknown>,
  token?: string,
): Promise<{ response: Response; metrics: DbMetrics }> {
  const instrumented = instrumentDb(env.DB);
  const payload = token == null ? body : { i: token, ...body };
  const response = await app.request(
    `${TEST_ORIGIN}${pathname}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
    { ...env, DB: instrumented.db } as Env,
  );
  return { response, metrics: instrumented.metrics };
}

/** Seeds a local author and one public post. */
async function seedBudgetPost(username: string): Promise<{
  actorId: string;
  postId: string;
}> {
  const user = await seedUser(env.DB, { username });
  const actor = await seedLocalActor(env.DB, user);
  const now = new Date().toISOString();
  const id = ulid();
  const uri = `${TEST_ORIGIN}/users/${username}/statuses/${id}`;
  await insertPost(env.DB, {
    id,
    actor_id: actor.id,
    uri,
    url: uri,
    type: "Note",
    content_html: "<p>budget</p>",
    content_source: "budget",
    summary: null,
    sensitive: 0,
    visibility: "public",
    language: null,
    published_at: now,
    in_reply_to_uri: null,
    raw_json: null,
    is_local: 1,
    created_at: now,
    updated_at: now,
  });
  return { actorId: actor.id, postId: id };
}

describe("D1 query budgets", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("keeps /api/meta to one batch", async () => {
    const instrumented = instrumentDb(env.DB);
    const response = await app.request(
      `${TEST_ORIGIN}/api/meta`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      { ...env, DB: instrumented.db } as Env,
    );
    expect(response.status).toBe(200);
    expect(instrumented.metrics.requests).toBeLessThanOrEqual(2);
    expect(instrumented.metrics.rowsRead).toBeLessThanOrEqual(20);

    instrumented.metrics.reset();
    const cached = await app.request(
      `${TEST_ORIGIN}/api/meta`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      },
      { ...env, DB: instrumented.db } as Env,
    );
    expect(cached.status).toBe(200);
    expect(instrumented.metrics.requests).toBe(0);
  });

  it("does not add timeline requests as posts grow", async () => {
    const small = await timelineRequestCount(5);
    const large = await timelineRequestCount(30);

    expect(large.requests).toBe(small.requests);
    expect(large.requests).toBeLessThanOrEqual(6);
    expect(large.statements).toBeLessThanOrEqual(40);
    expect(large.rowsRead).toBeGreaterThan(0);
    expect(large.rowsRead).toBeLessThanOrEqual(200);
  });

  it("keeps /api/notes/show within a small budget", async () => {
    const user = await seedUser(env.DB, { username: `show_${ulid()}` });
    const actor = await seedLocalActor(env.DB, user);
    const id = ulid();
    const uri = `${TEST_ORIGIN}/users/${user.username}/statuses/${id}`;
    const now = new Date().toISOString();
    await insertPost(env.DB, {
      id,
      actor_id: actor.id,
      uri,
      url: uri,
      type: "Note",
      content_html: "<p>show</p>",
      content_source: "show",
      summary: null,
      sensitive: 0,
      visibility: "public",
      language: null,
      published_at: now,
      in_reply_to_uri: null,
      raw_json: null,
      is_local: 1,
      created_at: now,
      updated_at: now,
    });

    const instrumented = instrumentDb(env.DB);
    const response = await app.request(
      `${TEST_ORIGIN}/api/notes/show`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ noteId: id }),
      },
      { ...env, DB: instrumented.db } as Env,
    );
    expect(response.status).toBe(200);
    expect(instrumented.metrics.requests).toBeLessThanOrEqual(3);
    expect(instrumented.metrics.rowsRead).toBeLessThanOrEqual(10);
  });

  it("keeps /api/i within a small budget", async () => {
    const user = await seedUser(env.DB, { username: `budget_i_${ulid()}` });
    await seedLocalActor(env.DB, user);
    const token = await seedAccessToken(env.DB, user.id);

    const { response, metrics } = await postJson("/api/i", {}, token);
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(4);
    expect(metrics.statements).toBeLessThanOrEqual(8);
    expect(metrics.rowsRead).toBeLessThanOrEqual(10);
  });

  it("keeps /api/users/show within a small budget", async () => {
    const user = await seedUser(env.DB, { username: `budget_show_${ulid()}` });
    await seedLocalActor(env.DB, user);

    const { response, metrics } = await postJson("/api/users/show", {
      userId: user.id,
    });
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(3);
    expect(metrics.statements).toBeLessThanOrEqual(6);
    expect(metrics.rowsRead).toBeLessThanOrEqual(5);
  });

  it("keeps /api/notes/create within a small budget", async () => {
    const user = await seedUser(env.DB, {
      username: `budget_create_${ulid()}`,
    });
    await seedLocalActor(env.DB, user);
    const token = await seedAccessToken(env.DB, user.id);

    const { response, metrics } = await postJson(
      "/api/notes/create",
      { text: "budget" },
      token,
    );
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(5);
    expect(metrics.statements).toBeLessThanOrEqual(6);
    expect(metrics.rowsWritten).toBeGreaterThan(0);
  });

  it("keeps /api/notes/favorites/create within a small budget", async () => {
    const user = await seedUser(env.DB, { username: `budget_fav_${ulid()}` });
    await seedLocalActor(env.DB, user);
    const token = await seedAccessToken(env.DB, user.id);
    const target = await seedBudgetPost(`budget_fav_target_${ulid()}`);

    const { response, metrics } = await postJson(
      "/api/notes/favorites/create",
      { noteId: target.postId },
      token,
    );
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(6);
    expect(metrics.statements).toBeLessThanOrEqual(7);
    expect(metrics.rowsWritten).toBeGreaterThan(0);
  });

  it("does not add requests as notifications grow", async () => {
    const user = await seedUser(env.DB, { username: `budget_notif_${ulid()}` });
    await seedLocalActor(env.DB, user);
    const token = await seedAccessToken(env.DB, user.id);
    const source = await seedBudgetPost(`budget_notif_src_${ulid()}`);

    for (let index = 0; index < 10; index++) {
      await insertNotification(env.DB, {
        id: ulid(),
        userId: user.id,
        actorId: source.actorId,
        type: "favourite",
        postId: source.postId,
        createdAt: new Date().toISOString(),
      });
    }

    const { response, metrics } = await postJson(
      "/api/i/notifications",
      { limit: 20 },
      token,
    );
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(7);
    expect(metrics.statements).toBeLessThanOrEqual(14);
    expect(metrics.rowsRead).toBeLessThanOrEqual(30);
  });

  it("caches instance stats for the Mastodon instance endpoint", async () => {
    const instrumented = instrumentDb(env.DB);
    const first = await app.request(
      `${TEST_ORIGIN}/api/v1/instance`,
      { method: "GET" },
      { ...env, DB: instrumented.db } as Env,
    );
    expect(first.status).toBe(200);
    expect(instrumented.metrics.requests).toBeLessThanOrEqual(1);

    instrumented.metrics.reset();
    const second = await app.request(
      `${TEST_ORIGIN}/api/v1/instance`,
      { method: "GET" },
      { ...env, DB: instrumented.db } as Env,
    );
    expect(second.status).toBe(200);
    expect(instrumented.metrics.requests).toBe(0);
  });
});

it("does not add user-note requests as renotes grow", async () => {
  const author = await seedUser(env.DB, { username: `renote_src_${ulid()}` });
  const authorActor = await seedLocalActor(env.DB, author);
  const target = await seedUser(env.DB, { username: `renote_dst_${ulid()}` });
  const targetActor = await seedLocalActor(env.DB, target);
  const now = new Date().toISOString();
  for (let index = 0; index < 20; index++) {
    const id = ulid();
    const uri = `${TEST_ORIGIN}/users/${author.username}/statuses/${id}`;
    await insertPost(env.DB, {
      id,
      actor_id: authorActor.id,
      uri,
      url: uri,
      type: "Note",
      content_html: "<p>renote source</p>",
      content_source: "renote source",
      summary: null,
      sensitive: 0,
      visibility: "public",
      language: null,
      published_at: now,
      in_reply_to_uri: null,
      raw_json: null,
      is_local: 1,
      created_at: now,
      updated_at: now,
    });
    await addAnnounce(env.DB, {
      id: ulid(),
      actorId: targetActor.id,
      postId: id,
      uri: `${TEST_ORIGIN}/users/${target.username}/activities/${ulid()}`,
      createdAt: now,
    });
  }

  const instrumented = instrumentDb(env.DB);
  const response = await app.request(
    `${TEST_ORIGIN}/api/users/notes`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userId: target.id, limit: 20 }),
    },
    { ...env, DB: instrumented.db } as Env,
  );
  expect(response.status).toBe(200);
  expect(instrumented.metrics.requests).toBeLessThanOrEqual(6);
});
