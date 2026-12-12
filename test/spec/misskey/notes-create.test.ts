import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import * as v from "valibot";

import { noteCreateSchema } from "../../../src/api/misskey/schemas.ts";
import { resetDb } from "../../helpers/db.ts";
import { call, errorCode, signedIn } from "../helpers.ts";

/**
 * Misskey `notes/create` specification.
 *
 * These tests describe behavior the server does not implement yet. They use
 * `it.fails` so the suite stays green until the behavior lands; removing the
 * `.fails` marker is the completion signal.
 */

describe("spec: notes/create", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("creates a poll instead of silently dropping it", async () => {
    const { token } = await signedIn("spec_poll");
    const response = await call(
      "notes/create",
      {
        text: "poll",
        poll: {
          choices: ["one", "two"],
          multiple: false,
          expiresAt: null,
        },
      },
      token,
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      createdNote?: { poll?: { choices?: Array<{ text: string }> } | null };
    };
    expect(body.createdNote?.poll).toBeDefined();
    expect(
      body.createdNote?.poll?.choices?.map((choice) => choice.text),
    ).toEqual(["one", "two"]);
  });

  it("rejects cw longer than 100 characters", async () => {
    const { token } = await signedIn("spec_cw");
    const response = await call(
      "notes/create",
      { text: "cw", cw: "c".repeat(101) },
      token,
    );

    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("INVALID_PARAM");
  });

  it("rejects an empty cw instead of treating it as absent", async () => {
    const { token } = await signedIn("spec_cw_empty");
    const response = await call("notes/create", { text: "cw", cw: "" }, token);

    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("INVALID_PARAM");
  });

  it("limits a specified note to visibleUserIds", async () => {
    const author = await signedIn("spec_visible_author");
    const allowed = await signedIn("spec_visible_allowed");
    const denied = await signedIn("spec_visible_denied");

    const created = await call(
      "notes/create",
      {
        text: "specified",
        visibility: "specified",
        visibleUserIds: [allowed.user.id],
      },
      author.token,
    );
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as {
      createdNote?: { id?: string };
    };
    const noteId = createdBody.createdNote?.id;
    if (noteId == null) throw new Error("createdNote.id is missing");

    expect((await call("notes/show", { noteId }, allowed.token)).status).toBe(
      200,
    );
    expect((await call("notes/show", { noteId }, denied.token)).status).toBe(
      404,
    );
  });

  it("rejects duplicate fileIds", () => {
    const parsed = v.safeParse(noteCreateSchema, {
      text: "files",
      fileIds: ["file-1", "file-1"],
    });

    expect(parsed.success).toBe(false);
  });
});

describe("spec: notes/polls", () => {
  beforeEach(async () => {
    await resetDb(env.DB);
  });

  it("records a vote and rejects a second vote for single-choice polls", async () => {
    const author = await signedIn("spec_poll_author");
    const voter = await signedIn("spec_poll_voter");
    const created = await call(
      "notes/create",
      { text: "poll", poll: { choices: ["one", "two"], multiple: false } },
      author.token,
    );
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as {
      createdNote: { id: string };
    };

    const vote = await call(
      "notes/polls/vote",
      { noteId: createdBody.createdNote.id, choice: 1 },
      voter.token,
    );
    expect(vote.status).toBe(204);

    const shown = await call("notes/show", {
      noteId: createdBody.createdNote.id,
    });
    const shownBody = (await shown.json()) as {
      poll: { choices: Array<{ votes: number; isVoted: boolean }> };
    };
    expect(shownBody.poll.choices[1]?.votes).toBe(1);
    expect(shownBody.poll.choices[1]?.isVoted).toBe(false);

    const own = await call(
      "notes/show",
      {
        noteId: createdBody.createdNote.id,
      },
      voter.token,
    );
    const ownBody = (await own.json()) as {
      poll: { choices: Array<{ isVoted: boolean }> };
    };
    expect(ownBody.poll.choices[1]?.isVoted).toBe(true);

    const again = await call(
      "notes/polls/vote",
      { noteId: createdBody.createdNote.id, choice: 1 },
      voter.token,
    );
    expect(again.status).toBe(400);
    expect(await errorCode(again)).toBe("ALREADY_VOTED");
  });
});
