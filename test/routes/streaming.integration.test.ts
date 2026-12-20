import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { ulid } from "ulid";

import { app } from "../../src/app.ts";
import { publishNote, publishRenote } from "../../src/api/streaming.ts";
import { createNotification } from "../../src/domain/notifications.ts";
import { createLocalPost } from "../../src/domain/posts.ts";
import { reblogPost } from "../../src/domain/interactions.ts";
import { upsertFollow } from "../../src/db/tables/follows.ts";
import {
  createStreamingTicket,
  type StreamingKind,
} from "../../src/lib/stream-ticket.ts";
import {
  resetDb,
  seedAccessToken,
  seedLocalActor,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";

/**
 * The hub is a Durable Object. Tests connect to it directly and mint the same
 * signed ticket the Worker sets, so no real HTTP upgrade is involved.
 */

interface Incoming {
  type: string;
  body?: { id?: string; type?: string; body?: Record<string, unknown> };
  event?: string;
  payload?: string;
}

async function connect(headers: Record<string, string>): Promise<WebSocket> {
  const forwarded = { ...headers };
  const actorId = forwarded["x-stream-actor"];
  if (actorId != null) {
    const kind = forwarded["x-stream-kind"] as StreamingKind | undefined;
    delete forwarded["x-stream-actor"];
    if (env.USER_KEK == null) throw new Error("USER_KEK is not configured");
    forwarded["x-stream-ticket"] = await createStreamingTicket(
      env.USER_KEK,
      actorId,
      kind ?? "mastodon-public",
    );
  }
  const stub = env.STREAMING.get(env.STREAMING.idFromName("hub"));
  const response = await stub.fetch("https://streaming.internal/", {
    headers: { upgrade: "websocket", ...forwarded },
  });
  expect(response.status).toBe(101);
  const ws = response.webSocket;
  if (ws == null) throw new Error("expected a websocket");
  ws.accept();
  return ws;
}

function next(
  ws: WebSocket,
  predicate: (message: Incoming) => boolean,
): Promise<Incoming> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener("message", listener);
      reject(new Error("timed out waiting for a websocket message"));
    }, 3000);
    const listener = (event: MessageEvent) => {
      const message = JSON.parse(String(event.data)) as Incoming;
      if (!predicate(message)) return;
      clearTimeout(timer);
      ws.removeEventListener("message", listener);
      resolve(message);
    };
    ws.addEventListener("message", listener);
  });
}

describe("streaming", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("allows anonymous public timelines but not authenticated ones", async () => {
    const user = await seedUser(env.DB, { username: "alice" });
    await seedLocalActor(env.DB, user);
    const post = await createLocalPost(env.DB, user, TEST_ORIGIN, {
      content: "hello stream",
    });
    if (!post.ok) throw new Error("failed to create post");

    const ws = await connect({ "x-stream-kind": "misskey" });
    await next(ws, (message) => message.type === "hello");

    ws.send(
      JSON.stringify({
        type: "connect",
        body: { channel: "localTimeline", id: "local" },
      }),
    );
    await next(
      ws,
      (message) => message.type === "connected" && message.body?.id === "local",
    );
    ws.send(
      JSON.stringify({
        type: "connect",
        body: { channel: "hybridTimeline", id: "hybrid" },
      }),
    );
    await next(
      ws,
      (message) =>
        message.type === "connected" && message.body?.id === "hybrid",
    );

    const local = next(
      ws,
      (message) =>
        message.type === "channel" &&
        message.body?.id === "localTimeline" &&
        message.body?.type === "note",
    );
    await publishNote(env, TEST_ORIGIN, post.post, true);
    const delivered = await local;
    expect(delivered.body?.body?.id).toBe(post.post.id);

    // hybridTimeline requires a signed-in viewer; it must not see this note.
    const unexpected = await Promise.race([
      next(
        ws,
        (message) =>
          message.type === "channel" && message.body?.id === "hybridTimeline",
      ).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    expect(unexpected).toBe(false);
    ws.close();
  });

  it("honours withRenotes and withReplies", async () => {
    const user = await seedUser(env.DB, { username: "alice" });
    const actor = await seedLocalActor(env.DB, user);
    const target = await createLocalPost(env.DB, user, TEST_ORIGIN, {
      content: "target",
    });
    if (!target.ok) throw new Error("failed to create target");

    const ws = await connect({ "x-stream-kind": "misskey" });
    await next(ws, (message) => message.type === "hello");
    ws.send(
      JSON.stringify({
        type: "connect",
        body: {
          channel: "localTimeline",
          id: "local",
          params: { withRenotes: false, withReplies: false },
        },
      }),
    );
    await next(ws, (message) => message.type === "connected");

    const announce = await reblogPost(
      env,
      TEST_ORIGIN,
      user,
      actor,
      target.post,
    );
    expect(announce?.created).toBe(true);
    const boost = await env.DB.prepare(
      "select * from announces where actor_id = ?1 and post_id = ?2",
    )
      .bind(actor.id, target.post.id)
      .first<{
        id: string;
        actor_id: string;
        post_id: string;
        uri: string;
        local_only: number;
        created_at: string;
      }>();
    if (boost == null) throw new Error("announce not stored");
    await publishRenote(env, boost, target.post, actor, true);

    const noRenote = await Promise.race([
      next(
        ws,
        (message) =>
          message.type === "channel" && message.body?.type === "note",
      ).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    expect(noRenote).toBe(false);
    ws.close();
  });

  it("does not stream a boost of another user's followers-only note", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const bob = await seedUser(env.DB, { username: "bob" });
    const bobActor = await seedLocalActor(env.DB, bob);
    const carol = await seedUser(env.DB, { username: "carol" });
    const carolActor = await seedLocalActor(env.DB, carol);
    const secret = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "followers-only secret",
      visibility: "followers",
    });
    if (!secret.ok) throw new Error("failed to create post");

    const boost = await reblogPost(
      env,
      TEST_ORIGIN,
      bob,
      bobActor,
      secret.post,
    );
    if (boost == null) throw new Error("failed to reblog");
    expect(boost.created).toBe(true);

    const now = new Date().toISOString();
    await upsertFollow(env.DB, {
      id: ulid(),
      follower_id: carolActor.id,
      followee_id: bobActor.id,
      state: "accepted",
      uri: `${TEST_ORIGIN}/follows/${ulid()}`,
      created_at: now,
      accepted_at: now,
    });

    const ws = await connect({
      "x-stream-kind": "misskey",
      "x-stream-actor": carolActor.id,
    });
    await next(ws, (message) => message.type === "hello");
    ws.send(
      JSON.stringify({
        type: "connect",
        body: { channel: "homeTimeline", id: "home" },
      }),
    );
    await next(ws, (message) => message.type === "connected");

    await publishRenote(env, boost.announce, secret.post, bobActor, true);

    const leaked = await Promise.race([
      next(
        ws,
        (message) =>
          message.type === "channel" && message.body?.type === "note",
      ).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    expect(leaked).toBe(false);
    ws.close();
  });

  it("pushes notification and mention events to the main channel", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const aliceActor = await seedLocalActor(env.DB, alice);
    const bob = await seedUser(env.DB, { username: "bob" });
    const bobActor = await seedLocalActor(env.DB, bob);
    const post = await createLocalPost(env.DB, bob, TEST_ORIGIN, {
      content: "mention target",
    });
    if (!post.ok) throw new Error("failed to create post");

    const ws = await connect({
      "x-stream-kind": "misskey",
      "x-stream-actor": aliceActor.id,
    });
    await next(ws, (message) => message.type === "hello");
    ws.send(
      JSON.stringify({
        type: "connect",
        body: { channel: "main", id: "main" },
      }),
    );
    await next(ws, (message) => message.type === "connected");

    const notificationEvent = next(
      ws,
      (message) =>
        message.type === "channel" &&
        message.body?.id === "main" &&
        message.body?.type === "notification",
    );
    const mentionEvent = next(
      ws,
      (message) =>
        message.type === "channel" &&
        message.body?.id === "main" &&
        message.body?.type === "mention",
    );
    await createNotification(env, {
      id: ulid(),
      userId: alice.id,
      actorId: bobActor.id,
      type: "mention",
      postId: post.post.id,
      createdAt: new Date().toISOString(),
    });

    const notification = await notificationEvent;
    expect(notification.body?.body?.type).toBe("mention");
    const mention = await mentionEvent;
    expect(mention.body?.body?.id).toBe(post.post.id);
    ws.close();
  });

  it("pushes Mastodon notification events to the user stream, including followers-only notes", async () => {
    const alice = await seedUser(env.DB, { username: "alice" });
    const aliceActor = await seedLocalActor(env.DB, alice);
    const bob = await seedUser(env.DB, { username: "bob" });
    const bobActor = await seedLocalActor(env.DB, bob);
    const post = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "followers-only notification",
      visibility: "followers",
    });
    if (!post.ok) throw new Error("failed to create post");

    const ws = await connect({
      "x-stream-kind": "mastodon-user",
      "x-stream-actor": aliceActor.id,
    });
    const notificationEvent = next(
      ws,
      (message) => message.event === "notification",
    );
    await createNotification(env, {
      id: ulid(),
      userId: alice.id,
      actorId: bobActor.id,
      type: "reaction",
      postId: post.post.id,
      reaction: "🎉",
      createdAt: new Date().toISOString(),
    });

    const event = await notificationEvent;
    const payload = JSON.parse(event.payload ?? "{}") as {
      type: string;
      account: { username: string };
      status: { id: string } | null;
    };
    expect(payload.type).toBe("favourite");
    expect(payload.account.username).toBe("bob");
    expect(payload.status?.id).toBe(post.post.id);
    ws.close();
  });
});

describe("streaming route", () => {
  const upgrade = {
    upgrade: "websocket",
    connection: "Upgrade",
    "sec-websocket-version": "13",
    "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
  };

  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("upgrades a valid Misskey token", async () => {
    const user = await seedUser(env.DB, { username: "ws_route" });
    await seedLocalActor(env.DB, user);
    const token = await seedAccessToken(env.DB, user.id);

    const response = await app.request(
      `${TEST_ORIGIN}/streaming?i=${token}`,
      { headers: upgrade },
      env,
    );
    expect(response.status).toBe(101);
    expect(response.webSocket).not.toBeNull();
  });

  it("rejects an invalid token with 401", async () => {
    const response = await app.request(
      `${TEST_ORIGIN}/streaming?i=bogus`,
      { headers: upgrade },
      env,
    );
    expect(response.status).toBe(401);
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(body.error.code).toBe("AUTHENTICATION_REQUIRED");
  });

  it("ignores a client-supplied x-stream-actor on an anonymous connection", async () => {
    const victim = await seedUser(env.DB, { username: "victim" });
    const victimActor = await seedLocalActor(env.DB, victim);
    const sender = await seedUser(env.DB, { username: "sender" });
    const senderActor = await seedLocalActor(env.DB, sender);
    const post = await createLocalPost(env.DB, sender, TEST_ORIGIN, {
      content: "private notification body",
    });
    if (!post.ok) throw new Error("failed to create post");

    const response = await app.request(
      `${TEST_ORIGIN}/streaming`,
      {
        headers: {
          ...upgrade,
          "x-stream-actor": victimActor.id,
        },
      },
      env,
    );
    expect(response.status).toBe(101);
    const ws = response.webSocket;
    if (ws == null) throw new Error("expected a websocket");
    ws.accept();
    await next(ws, (message) => message.type === "hello");
    ws.send(
      JSON.stringify({
        type: "connect",
        body: { channel: "main", id: "main" },
      }),
    );
    await next(
      ws,
      (message) => message.type === "connected" && message.body?.id === "main",
    );

    await createNotification(env, {
      id: ulid(),
      userId: victim.id,
      actorId: senderActor.id,
      type: "mention",
      postId: post.post.id,
      createdAt: new Date().toISOString(),
    });

    const leaked = await Promise.race([
      next(
        ws,
        (message) =>
          message.type === "channel" &&
          message.body?.id === "main" &&
          message.body?.type === "notification",
      ).then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
    ]);
    expect(leaked).toBe(false);
    ws.close();
  });
});
