import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { setReaction } from "../../../src/db/tables/emoji-reactions.ts";
import { resetDb } from "../../helpers/db.ts";
import { call, seedPost, signedIn } from "../helpers.ts";

/**
 * Misskey `notes/reactions` specification.
 *
 * `type` and cursor pagination are not implemented yet; these specs stay
 * failing until they are.
 */

describe("spec: notes/reactions", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it.fails("filters by reaction type", async () => {
    const target = await signedIn("spec_reaction_target");
    const postId = await seedPost(target.actor.id);
    const alice = await signedIn("spec_reaction_alice");
    const bob = await signedIn("spec_reaction_bob");

    await setReaction(env.DB, {
      id: "01J00000000000000000000001",
      postId,
      actorId: alice.actor.id,
      reaction: "👍",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await setReaction(env.DB, {
      id: "01J00000000000000000000002",
      postId,
      actorId: bob.actor.id,
      reaction: "🎉",
      createdAt: "2026-01-02T00:00:00.000Z",
    });

    const response = await call("notes/reactions", {
      noteId: postId,
      type: "👍",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Array<{ type: string }>;
    expect(body).toHaveLength(1);
    expect(body[0]?.type).toBe("👍");
  });

  it.fails("paginates with untilId", async () => {
    const target = await signedIn("spec_reaction_cursor_target");
    const postId = await seedPost(target.actor.id);
    const alice = await signedIn("spec_reaction_cursor_alice");
    const bob = await signedIn("spec_reaction_cursor_bob");
    const carol = await signedIn("spec_reaction_cursor_carol");

    for (const [id, actor, createdAt] of [
      ["01J00000000000000000000001", alice, "2026-01-01T00:00:00.000Z"],
      ["01J00000000000000000000002", bob, "2026-01-02T00:00:00.000Z"],
      ["01J00000000000000000000003", carol, "2026-01-03T00:00:00.000Z"],
    ] as const) {
      await setReaction(env.DB, {
        id,
        postId,
        actorId: actor.actor.id,
        reaction: "👍",
        createdAt,
      });
    }

    const response = await call("notes/reactions", {
      noteId: postId,
      untilId: "01J00000000000000000000002",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Array<{ id: string }>;
    expect(body.map((reaction) => reaction.id)).toEqual([
      "01J00000000000000000000001",
    ]);
  });
});
