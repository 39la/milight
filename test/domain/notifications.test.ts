// SPDX-License-Identifier: AGPL-3.0-or-later

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { createNotification } from "../../src/domain/notifications.ts";
import {
  clearNotifications,
  listNotifications,
  type NotificationType,
} from "../../src/db/tables/notifications.ts";
import {
  deleteFollowBetween,
  upsertFollow,
} from "../../src/db/tables/follows.ts";
import type { ActorRecord } from "../../src/db/tables/actors.ts";
import type { UserRecord } from "../../src/db/tables/users.ts";
import { resetDb, seedLocalActor, seedUser } from "../helpers/db.ts";

let alice: UserRecord;
let bob: UserRecord;
let aliceActor: ActorRecord;
let bobActor: ActorRecord;

beforeEach(async () => {
  await resetDb(env.DB);
  alice = await seedUser(env.DB, { username: "alice" });
  bob = await seedUser(env.DB, { username: "bob" });
  aliceActor = await seedLocalActor(env.DB, alice);
  bobActor = await seedLocalActor(env.DB, bob);
});

async function setConfig(
  user: UserRecord,
  config: Record<string, { type: string; userListId?: string }>,
): Promise<void> {
  await env.DB.prepare(
    "update users set notification_recieve_config = ? where id = ?",
  )
    .bind(JSON.stringify(config), user.id)
    .run();
}

async function follow(
  follower: ActorRecord,
  followee: ActorRecord,
): Promise<void> {
  const now = new Date().toISOString();
  await upsertFollow(env.DB, {
    id: crypto.randomUUID(),
    follower_id: follower.id,
    followee_id: followee.id,
    state: "accepted",
    uri: `https://example.test/follows/${crypto.randomUUID()}`,
    created_at: now,
    accepted_at: now,
  });
}

async function deliver(
  type: NotificationType,
  extra: { reaction?: string } = {},
): Promise<number> {
  await createNotification(env, {
    id: crypto.randomUUID(),
    userId: alice.id,
    actorId: bobActor.id,
    type,
    postId: null,
    createdAt: new Date().toISOString(),
    ...extra,
  });
  return (await listNotifications(env.DB, alice.id, { limit: 50 })).length;
}

describe("notification receive config", () => {
  it("applies Misskey's following/follower perspective", async () => {
    await setConfig(alice, { follow: { type: "following" } });
    // Bob follows Alice: Alice does not follow Bob, so "following" is false.
    await follow(bobActor, aliceActor);
    expect(await deliver("follow")).toBe(0);
    await clearNotifications(env.DB, alice.id);

    // Alice follows Bob, so the recipient follows the notifier.
    await follow(aliceActor, bobActor);
    expect(await deliver("follow")).toBe(1);
    await clearNotifications(env.DB, alice.id);

    await deleteFollowBetween(env.DB, bobActor.id, aliceActor.id);
    await deleteFollowBetween(env.DB, aliceActor.id, bobActor.id);
    await setConfig(alice, { follow: { type: "follower" } });
    await follow(bobActor, aliceActor);
    expect(await deliver("follow")).toBe(1);
    await clearNotifications(env.DB, alice.id);

    await deleteFollowBetween(env.DB, bobActor.id, aliceActor.id);
    await follow(aliceActor, bobActor);
    expect(await deliver("follow")).toBe(0);
  });

  it("honours never and unimplemented list filters", async () => {
    await setConfig(alice, {
      reaction: { type: "never" },
      follow: { type: "list", userListId: "missing-list" },
    });
    expect(await deliver("reaction", { reaction: "🎉" })).toBe(0);
    expect(await deliver("follow")).toBe(0);
  });

  it("maps favourite and reblog config keys to Misskey's reaction/renote names", async () => {
    await setConfig(alice, {
      reaction: { type: "never" },
      renote: { type: "never" },
    });
    expect(await deliver("favourite")).toBe(0);
    expect(await deliver("reblog")).toBe(0);
    expect(await deliver("reaction", { reaction: "👍" })).toBe(0);
  });
});
