import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { UserRecord } from "../../src/db/tables/users.ts";
import {
  createLocalPost,
  PUBLIC_COLLECTION_URI,
  visibilityFromAudience,
} from "../../src/domain/posts.ts";
import { resetDb, seedUser, TEST_ORIGIN } from "../helpers/db.ts";

let alice: UserRecord;

beforeEach(async () => {
  await resetDb(env.DB);
  alice = await seedUser(env.DB, { username: "alice", displayName: "Alice" });
});

describe("createLocalPost", () => {
  it("rejects empty content", async () => {
    const result = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "   ",
    });
    expect(result).toEqual({ ok: false, reason: "empty_content" });
  });

  it("rejects content over the limit", async () => {
    const result = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "x".repeat(5001),
    });
    expect(result).toEqual({ ok: false, reason: "content_too_long" });
  });

  it("creates a public post", async () => {
    const result = await createLocalPost(env.DB, alice, TEST_ORIGIN, {
      content: "hello <world>",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.post.visibility).toBe("public");
    expect(result.post.content_html).toBe("<p>hello &lt;world&gt;</p>");
  });
});

describe("visibilityFromAudience", () => {
  const followers = "https://example.com/users/bob/followers";

  it("maps the public collection to public", () => {
    expect(visibilityFromAudience([PUBLIC_COLLECTION_URI], [], null)).toBe(
      "public",
    );
  });

  it("maps a public cc to unlisted", () => {
    expect(
      visibilityFromAudience([followers], [PUBLIC_COLLECTION_URI], followers),
    ).toBe("unlisted");
  });

  it("maps the followers collection to followers", () => {
    expect(visibilityFromAudience([followers], [], followers)).toBe(
      "followers",
    );
  });

  it("maps an audience without public or followers to direct", () => {
    expect(
      visibilityFromAudience(
        ["https://example.com/users/carol"],
        [],
        followers,
      ),
    ).toBe("direct");
  });
});
