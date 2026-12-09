// SPDX-License-Identifier: AGPL-3.0-or-later

import { env } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";

import {
  hasRemoteFollowers,
  listFollowerRecipients,
  listFollowingUris,
} from "../../src/db/tables/follows.ts";

const NOW = "2026-12-09T00:00:00.000Z";

async function seed(
  suffix: string,
  state: "accepted" | "pending",
): Promise<void> {
  const local = `local-${suffix}`;
  const remote = `remote-${suffix}`;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO actors (id, preferred_username, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(
      local,
      `alice_${suffix}`,
      `https://local.test/users/${suffix}`,
      NOW,
      NOW,
    ),
    env.DB.prepare(
      "INSERT INTO actors (id, preferred_username, domain, uri, inbox_url, shared_inbox_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      remote,
      `bob_${suffix}`,
      "remote.test",
      `https://remote.test/users/${suffix}`,
      `https://remote.test/users/${suffix}/inbox`,
      "https://remote.test/inbox",
      NOW,
      NOW,
    ),
    env.DB.prepare(
      "INSERT INTO follows (id, follower_id, followee_id, state, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(
      `follow-${suffix}`,
      remote,
      local,
      state,
      NOW,
      state === "accepted" ? NOW : null,
    ),
  ]);
}

describe("listFollowerRecipients", () => {
  it("returns the inboxes Fedify needs for delivery", async () => {
    await seed("accepted", "accepted");
    expect(
      (await listFollowerRecipients(env.DB, "local-accepted")).items,
    ).toEqual([
      {
        uri: "https://remote.test/users/accepted",
        inboxUrl: "https://remote.test/users/accepted/inbox",
        sharedInboxUrl: "https://remote.test/inbox",
      },
    ]);
  });

  it("ignores pending follows", async () => {
    await seed("pending", "pending");
    expect(
      (await listFollowerRecipients(env.DB, "local-pending")).items,
    ).toEqual([]);
  });
});

describe("hasRemoteFollowers", () => {
  it("is true for an accepted remote follower", async () => {
    await seed("has-accepted", "accepted");
    expect(await hasRemoteFollowers(env.DB, "local-has-accepted")).toBe(true);
  });

  it("is false for a pending remote follower", async () => {
    await seed("has-pending", "pending");
    expect(await hasRemoteFollowers(env.DB, "local-has-pending")).toBe(false);
  });

  it("is false for a local follower", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO actors (id, preferred_username, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(
        "local-followee",
        "carol",
        "https://local.test/users/carol",
        NOW,
        NOW,
      ),
      env.DB.prepare(
        "INSERT INTO actors (id, preferred_username, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(
        "local-follower",
        "dave",
        "https://local.test/users/dave",
        NOW,
        NOW,
      ),
      env.DB.prepare(
        "INSERT INTO follows (id, follower_id, followee_id, state, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(
        "follow-local",
        "local-follower",
        "local-followee",
        "accepted",
        NOW,
        NOW,
      ),
    ]);
    expect(await hasRemoteFollowers(env.DB, "local-followee")).toBe(false);
  });
});

describe("collection pagination", () => {
  async function seedManyFollowers(): Promise<void> {
    const statements = [
      env.DB.prepare(
        "INSERT INTO actors (id, preferred_username, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ).bind("local-page", "page", "https://local.test/users/page", NOW, NOW),
    ];
    for (const n of [1, 2, 3]) {
      statements.push(
        env.DB.prepare(
          "INSERT INTO actors (id, preferred_username, domain, uri, inbox_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          `remote-page-${n}`,
          `page_${n}`,
          "remote.test",
          `https://remote.test/users/page_${n}`,
          `https://remote.test/users/page_${n}/inbox`,
          NOW,
          NOW,
        ),
        env.DB.prepare(
          "INSERT INTO follows (id, follower_id, followee_id, state, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(
          `follow-page-${n}`,
          `remote-page-${n}`,
          "local-page",
          "accepted",
          NOW,
          NOW,
        ),
      );
    }
    await env.DB.batch(statements);
  }

  it("pages followers by ULID cursor", async () => {
    await seedManyFollowers();

    const first = await listFollowerRecipients(env.DB, "local-page", {
      limit: 2,
    });
    expect(first.items.map((item) => item.uri)).toEqual([
      "https://remote.test/users/page_3",
      "https://remote.test/users/page_2",
    ]);
    expect(first.nextCursor).toBe("follow-page-2");

    const second = await listFollowerRecipients(env.DB, "local-page", {
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.items.map((item) => item.uri)).toEqual([
      "https://remote.test/users/page_1",
    ]);
    expect(second.nextCursor).toBeNull();
  });

  it("pages following by ULID cursor", async () => {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO actors (id, preferred_username, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(
        "local-following-page",
        "follower",
        "https://local.test/users/follower",
        NOW,
        NOW,
      ),
      ...[1, 2, 3].flatMap((n) => [
        env.DB.prepare(
          "INSERT INTO actors (id, preferred_username, domain, uri, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(
          `remote-followee-${n}`,
          `followee_${n}`,
          "remote.test",
          `https://remote.test/users/followee_${n}`,
          NOW,
          NOW,
        ),
        env.DB.prepare(
          "INSERT INTO follows (id, follower_id, followee_id, state, created_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(
          `follow-following-${n}`,
          "local-following-page",
          `remote-followee-${n}`,
          "accepted",
          NOW,
          NOW,
        ),
      ]),
    ]);

    const first = await listFollowingUris(env.DB, "local-following-page", {
      limit: 2,
    });
    expect(first.items).toEqual([
      "https://remote.test/users/followee_3",
      "https://remote.test/users/followee_2",
    ]);
    expect(first.nextCursor).toBe("follow-following-2");
  });
});
