// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeAll, describe, expect, test } from "vitest";

import {
  type FederationPair,
  type Json,
  createFederationPair,
  misskeyApi,
  milightApi,
  milightTimeline,
  resolveMilightUserOnMisskey,
  resolveMisskeyUserOnMilight,
  waitFor,
  waitForMilightFollowState,
  waitForMilightNotification,
  waitForMisskeyFollowState,
  waitForMisskeyTimelineText,
} from "./lab.ts";

describe("L4 lab replies from Misskey", () => {
  let pair: FederationPair;
  let noteOnMilight: Json;
  let noteOnMisskey: Json;

  beforeAll(async () => {
    pair = await createFederationPair();
    const [remoteOnMisskey, remoteOnMilight] = await Promise.all([
      resolveMilightUserOnMisskey(pair.misskey.token, pair.milight.username),
      resolveMisskeyUserOnMilight(pair.milight.token, pair.misskey.username),
    ]);
    await Promise.all([
      misskeyApi(
        "following/create",
        { userId: remoteOnMisskey.id },
        pair.misskey.token,
      ),
      milightApi(
        "following/create",
        { userId: remoteOnMilight.id },
        pair.milight.token,
      ),
    ]);
    await Promise.all([
      waitForMisskeyFollowState(
        pair.misskey,
        remoteOnMisskey.id,
        "isFollowing",
        true,
      ),
      waitForMilightFollowState(
        pair.milight,
        remoteOnMilight.id,
        "isFollowing",
        true,
      ),
    ]);
    const text = `reply target ${crypto.randomUUID()}`;
    noteOnMilight = (
      await milightApi("notes/create", { text }, pair.milight.token)
    ).createdNote as Json;
    noteOnMisskey = await waitForMisskeyTimelineText(pair.misskey, text);
  });

  test("a Misskey reply is linked into the milight thread and notified", async () => {
    const text = `reply from Misskey ${crypto.randomUUID()}`;
    const created = (
      await misskeyApi(
        "notes/create",
        { text, replyId: noteOnMisskey.id },
        pair.misskey.token,
      )
    ).createdNote as Json;

    const received = await waitFor(
      "milight timeline to contain the Misskey reply",
      async () => {
        const timeline = await milightTimeline(pair.milight);
        return timeline.find((note) => note.text === text) ?? null;
      },
    );
    expect(received.uri).toBe(`https://misskey.test/notes/${created.id}`);

    const shown = await milightApi(
      "notes/show",
      { noteId: received.id },
      pair.milight.token,
    );
    expect(shown.replyId).toBe(noteOnMilight.id);

    const parent = await milightApi(
      "notes/show",
      { noteId: noteOnMilight.id },
      pair.milight.token,
    );
    expect(parent.repliesCount).toBe(1);

    const replies = (await milightApi(
      "notes/replies",
      { noteId: noteOnMilight.id, limit: 20 },
      pair.milight.token,
    )) as Json[];
    expect(replies.map((reply) => reply.id)).toContain(received.id);

    const notification = await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "reply" &&
        item.note?.id === received.id &&
        item.user?.username === pair.misskey.username,
      "milight reply notification for the Misskey reply",
    );
    expect(notification.note?.replyId).toBe(noteOnMilight.id);
  });
});
