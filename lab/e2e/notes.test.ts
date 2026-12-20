// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeAll, describe, expect, test } from "vitest";

import {
  type FederationPair,
  createFederationPair,
  misskeyApi,
  milightApi,
  resolveMilightUserOnMisskey,
  resolveMisskeyUserOnMilight,
  waitForMilightFollowState,
  waitForMilightTimelineAbsence,
  waitForMilightTimelineText,
  waitForMisskeyFollowState,
  waitForMisskeyTimelineAbsence,
  waitForMisskeyTimelineText,
} from "./lab.ts";

describe("L4 lab notes", () => {
  let pair: FederationPair;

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
  });

  test("milight Note reaches the Misskey timeline and Delete removes it", async () => {
    const text = `milight note ${crypto.randomUUID()}`;
    const created = await milightApi(
      "notes/create",
      { text },
      pair.milight.token,
    );
    const noteId = created.createdNote.id as string;
    expect(typeof noteId).toBe("string");

    const received = await waitForMisskeyTimelineText(pair.misskey, text);
    expect(received.user.username).toBe(pair.milight.username);
    expect(received.user.host).toBe("milight.test");
    expect(received.uri).toBe(
      `https://milight.test/users/${pair.milight.username}/statuses/${noteId}`,
    );

    await milightApi("notes/delete", { noteId }, pair.milight.token);
    await waitForMisskeyTimelineAbsence(pair.misskey, text);
  });

  test("Misskey Note reaches the milight timeline and Delete removes it", async () => {
    const text = `misskey note ${crypto.randomUUID()}`;
    const created = await misskeyApi(
      "notes/create",
      { text },
      pair.misskey.token,
    );
    const noteId = created.createdNote.id as string;
    expect(typeof noteId).toBe("string");

    const received = await waitForMilightTimelineText(pair.milight, text);
    expect(received.user.username).toBe(pair.misskey.username);
    expect(received.user.host).toBe("misskey.test");
    expect(received.uri).toBe(`https://misskey.test/notes/${noteId}`);

    await misskeyApi("notes/delete", { noteId }, pair.misskey.token);
    await waitForMilightTimelineAbsence(pair.milight, text);
  });
});
