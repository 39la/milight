import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { ulid } from "ulid";

import { app } from "../../src/app.ts";
import type { Env } from "../../src/env.ts";
import { addAnnounce } from "../../src/db/tables/announces.ts";
import { setReaction } from "../../src/db/tables/emoji-reactions.ts";
import { upsertFollow } from "../../src/db/tables/follows.ts";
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
 * D1 round-trip budgets for the hot loops.
 *
 * D1 charges and waits per round trip, so the assertion is on `requests`
 * (a batch counts once), not on the number of SQL statements. The list tests
 * also assert that the count does not grow with the number of rows, which is
 * the N+1 regression guard.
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

/** Seeds a local account, actor, and token. */
async function seedBudgetActor(username: string) {
  const user = await seedUser(env.DB, { username });
  const actor = await seedLocalActor(env.DB, user);
  const token = await seedAccessToken(env.DB, user.id);
  return { user, actor, token };
}

/** Inserts one local post without going through the API. */
async function insertBudgetPost(
  actorId: string,
  options: { content?: string; inReplyToId?: string } = {},
): Promise<string> {
  const id = ulid();
  const now = new Date().toISOString();
  const uri = `${TEST_ORIGIN}/users/budget/statuses/${id}`;
  await insertPost(env.DB, {
    id,
    actor_id: actorId,
    uri,
    url: uri,
    type: "Note",
    content_html: `<p>${options.content ?? "budget"}</p>`,
    content_source: options.content ?? "budget",
    summary: null,
    sensitive: 0,
    visibility: "public",
    language: null,
    published_at: now,
    in_reply_to_id: options.inReplyToId ?? null,
    in_reply_to_uri:
      options.inReplyToId == null
        ? null
        : `${TEST_ORIGIN}/users/budget/statuses/${options.inReplyToId}`,
    raw_json: null,
    is_local: 1,
    created_at: now,
    updated_at: now,
  });
  return id;
}

/** Seeds an accepted follow between two local actors. */
async function seedBudgetFollow(
  followerId: string,
  followeeId: string,
): Promise<void> {
  const now = new Date().toISOString();
  await upsertFollow(env.DB, {
    id: ulid(),
    follower_id: followerId,
    followee_id: followeeId,
    state: "accepted",
    uri: `${TEST_ORIGIN}/follows/${ulid()}`,
    created_at: now,
    accepted_at: now,
  });
}

/** Seeds a local author and one public post. */
async function seedBudgetPost(username: string): Promise<{
  actorId: string;
  postId: string;
}> {
  const { actor } = await seedBudgetActor(username);
  return {
    actorId: actor.id,
    postId: await insertBudgetPost(actor.id),
  };
}

/** GETs a path and returns the response plus the D1 calls it made. */
async function getJson(
  pathname: string,
  token?: string,
): Promise<{ response: Response; metrics: DbMetrics }> {
  const instrumented = instrumentDb(env.DB);
  const response = await app.request(
    `${TEST_ORIGIN}${pathname}`,
    token == null ? {} : { headers: { authorization: `Bearer ${token}` } },
    { ...env, DB: instrumented.db } as Env,
  );
  return { response, metrics: instrumented.metrics };
}

async function childrenMetrics(replies: number): Promise<DbMetrics> {
  const author = await seedBudgetActor(`budget_children_${ulid()}`);
  const root = await insertBudgetPost(author.actor.id, { content: "root" });
  for (let index = 0; index < replies; index++) {
    await insertBudgetPost(author.actor.id, {
      content: `reply ${index}`,
      inReplyToId: root,
    });
  }

  const { response, metrics } = await postJson("/api/notes/children", {
    noteId: root,
    limit: 100,
  });
  expect(response.status).toBe(200);
  return metrics;
}

async function notificationListMetrics(count: number): Promise<DbMetrics> {
  const viewer = await seedBudgetActor(`budget_notif_${ulid()}`);
  const source = await seedBudgetPost(`budget_notif_src_${ulid()}`);
  const now = new Date().toISOString();
  for (let index = 0; index < count; index++) {
    await insertNotification(env.DB, {
      id: ulid(),
      userId: viewer.user.id,
      actorId: source.actorId,
      type: "favourite",
      postId: source.postId,
      createdAt: now,
    });
  }

  const { response, metrics } = await postJson(
    "/api/i/notifications",
    { limit: 100 },
    viewer.token,
  );
  expect(response.status).toBe(200);
  return metrics;
}

async function followerMetrics(count: number): Promise<DbMetrics> {
  const target = await seedBudgetActor(`budget_follow_target_${ulid()}`);
  for (let index = 0; index < count; index++) {
    const follower = await seedBudgetActor(`budget_follower_${ulid()}`);
    await seedBudgetFollow(follower.actor.id, target.actor.id);
  }

  const { response, metrics } = await postJson("/api/users/followers", {
    userId: target.user.id,
    limit: 100,
  });
  expect(response.status).toBe(200);
  return metrics;
}

async function reactionMetrics(count: number): Promise<DbMetrics> {
  const author = await seedBudgetActor(`budget_reaction_${ulid()}`);
  const postId = await insertBudgetPost(author.actor.id);
  const now = new Date().toISOString();
  for (let index = 0; index < count; index++) {
    const reactor = await seedBudgetActor(`budget_reactor_${ulid()}`);
    await setReaction(env.DB, {
      id: ulid(),
      postId,
      actorId: reactor.actor.id,
      reaction: "👍",
      createdAt: now,
    });
  }

  const { response, metrics } = await postJson("/api/notes/reactions", {
    noteId: postId,
    limit: 100,
  });
  expect(response.status).toBe(200);
  return metrics;
}

async function mastodonContextMetrics(replies: number): Promise<DbMetrics> {
  const author = await seedBudgetActor(`budget_context_${ulid()}`);
  const root = await insertBudgetPost(author.actor.id, { content: "root" });
  for (let index = 0; index < replies; index++) {
    await insertBudgetPost(author.actor.id, {
      content: `reply ${index}`,
      inReplyToId: root,
    });
  }

  const { response, metrics } = await getJson(
    `/api/v1/statuses/${root}/context`,
  );
  expect(response.status).toBe(200);
  return metrics;
}

async function mastodonHomeMetrics(announces: number): Promise<DbMetrics> {
  const viewer = await seedBudgetActor(`budget_home_${ulid()}`);
  const now = new Date().toISOString();
  for (let index = 0; index < announces; index++) {
    const booster = await seedBudgetActor(`budget_booster_${ulid()}`);
    await seedBudgetFollow(viewer.actor.id, booster.actor.id);
    const postId = await insertBudgetPost(booster.actor.id, {
      content: `boosted ${index}`,
    });
    await addAnnounce(env.DB, {
      id: ulid(),
      actorId: booster.actor.id,
      postId,
      uri: `${TEST_ORIGIN}/users/${booster.user.username}/activities/${ulid()}`,
      createdAt: now,
    });
  }

  const { response, metrics } = await getJson(
    "/api/v1/timelines/home",
    viewer.token,
  );
  expect(response.status).toBe(200);
  return metrics;
}

describe("D1 round-trip budgets", () => {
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
    // Counts, achievements, passkeys, and unread flags share one batch.
    expect(metrics.requests).toBeLessThanOrEqual(3);
    expect(metrics.statements).toBeLessThanOrEqual(9);
    expect(metrics.rowsRead).toBeLessThanOrEqual(10);
  });

  it("keeps /api/users/show within a small budget", async () => {
    const user = await seedUser(env.DB, { username: `budget_show_${ulid()}` });
    await seedLocalActor(env.DB, user);

    const { response, metrics } = await postJson("/api/users/show", {
      userId: user.id,
    });
    expect(response.status).toBe(200);
    // Profile visibility and viewer memo add bounded reads.
    expect(metrics.requests).toBeLessThanOrEqual(5);
    expect(metrics.statements).toBeLessThanOrEqual(8);
    expect(metrics.rowsRead).toBeLessThanOrEqual(12);
  });

  it("keeps authenticated /api/users/show within a small budget", async () => {
    const viewer = await seedBudgetActor(`budget_show_viewer_${ulid()}`);
    const target = await seedBudgetActor(`budget_show_target_${ulid()}`);
    await seedBudgetFollow(viewer.actor.id, target.actor.id);

    const { response, metrics } = await postJson(
      "/api/users/show",
      { userId: target.user.id },
      viewer.token,
    );
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(7);
    expect(metrics.statements).toBeLessThanOrEqual(12);
  });

  it("keeps notifications grouped within a small budget", async () => {
    const viewer = await seedBudgetActor(`budget_notif_grouped_${ulid()}`);
    const source = await seedBudgetPost(`budget_notif_grouped_src_${ulid()}`);
    const now = new Date().toISOString();
    for (let index = 0; index < 3; index++) {
      await insertNotification(env.DB, {
        id: ulid(),
        userId: viewer.user.id,
        actorId: source.actorId,
        type: "reaction",
        postId: source.postId,
        reaction: "👍",
        createdAt: now,
      });
    }
    const { response, metrics } = await postJson(
      "/api/i/notifications-grouped",
      { limit: 20 },
      viewer.token,
    );
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(5);
    expect(metrics.statements).toBeLessThanOrEqual(12);
  });

  it("keeps bulk /api/users/show constant for several users", async () => {
    const viewer = await seedBudgetActor(`budget_show_bulk_viewer_${ulid()}`);
    const targets = [];
    for (let index = 0; index < 4; index++) {
      targets.push(
        await seedBudgetActor(`budget_show_bulk_${index}_${ulid()}`),
      );
    }
    await seedBudgetFollow(viewer.actor.id, targets[0]!.actor.id);
    const { response, metrics } = await postJson(
      "/api/users/show",
      { userIds: targets.map((target) => target.user.id) },
      viewer.token,
    );
    expect(response.status).toBe(200);
    expect(metrics.requests).toBeLessThanOrEqual(7);
    expect(metrics.statements).toBeLessThanOrEqual(12);
  });

  it("caches profile charts for a short TTL", async () => {
    const actor = await seedBudgetActor(`budget_chart_${ulid()}`);
    const instrumented = instrumentDb(env.DB);
    const requestChart = () =>
      app.request(
        `${TEST_ORIGIN}/api/charts/user/notes`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: actor.actor.id, limit: 7 }),
        },
        { ...env, DB: instrumented.db } as Env,
      );
    instrumented.metrics.reset();
    const first = await requestChart();
    expect(first.status).toBe(200);
    expect(instrumented.metrics.requests).toBeGreaterThan(0);
    instrumented.metrics.reset();
    const second = await requestChart();
    expect(second.status).toBe(200);
    expect(instrumented.metrics.requests).toBe(0);
  });

  it("caches hashtags/trend for a short TTL", async () => {
    const instrumented = instrumentDb(env.DB);
    instrumented.metrics.reset();
    const first = await app.request(
      `${TEST_ORIGIN}/api/hashtags/trend`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 10 }),
      },
      { ...env, DB: instrumented.db } as Env,
    );
    expect(first.status).toBe(200);
    expect(instrumented.metrics.requests).toBeGreaterThan(0);

    instrumented.metrics.reset();
    const second = await app.request(
      `${TEST_ORIGIN}/api/hashtags/trend`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ limit: 10 }),
      },
      { ...env, DB: instrumented.db } as Env,
    );
    expect(second.status).toBe(200);
    expect(instrumented.metrics.requests).toBe(0);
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
    expect(response.status).toBe(204);
    expect(metrics.requests).toBeLessThanOrEqual(6);
    expect(metrics.statements).toBeLessThanOrEqual(7);
    expect(metrics.rowsWritten).toBeGreaterThan(0);
  });

  it("does not add requests as notifications grow", async () => {
    const small = await notificationListMetrics(2);
    const large = await notificationListMetrics(20);

    expect(large.requests).toBe(small.requests);
    expect(large.requests).toBeLessThanOrEqual(7);
    expect(large.statements).toBeLessThanOrEqual(14);
    expect(large.rowsRead).toBeLessThanOrEqual(100);
  });

  it("does not add requests as note children grow", async () => {
    const small = await childrenMetrics(2);
    const large = await childrenMetrics(20);

    expect(large.requests).toBe(small.requests);
    expect(large.requests).toBeLessThanOrEqual(8);
    expect(large.statements).toBeLessThanOrEqual(12);
  });

  it("does not add requests as follower lists grow", async () => {
    const small = await followerMetrics(2);
    const large = await followerMetrics(20);

    expect(large.requests).toBe(small.requests);
    // Two extra reads enforce followersVisibility before the list is served.
    expect(large.requests).toBeLessThanOrEqual(9);
    expect(large.statements).toBeLessThanOrEqual(16);
  });

  it("does not add requests as note reactions grow", async () => {
    const small = await reactionMetrics(2);
    const large = await reactionMetrics(20);

    expect(large.requests).toBe(small.requests);
    expect(large.requests).toBeLessThanOrEqual(4);
    expect(large.statements).toBeLessThanOrEqual(4);
  });

  it("does not add requests as Mastodon context replies grow", async () => {
    const small = await mastodonContextMetrics(2);
    const large = await mastodonContextMetrics(20);

    expect(large.requests).toBe(small.requests);
    expect(large.requests).toBeLessThanOrEqual(8);
  });

  it("does not add requests as Mastodon home boosts grow", async () => {
    const small = await mastodonHomeMetrics(2);
    const large = await mastodonHomeMetrics(20);

    expect(large.requests).toBe(small.requests);
    expect(large.requests).toBeLessThanOrEqual(12);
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
