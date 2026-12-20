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
  waitForMilightNotification,
  waitForMisskeyFollowState,
  type Json,
} from "./lab.ts";

describe("L4 lab follow", () => {
  let pair: FederationPair;
  let remoteOnMisskey: { id: string; user: Json };
  let remoteOnMilight: Json;

  beforeAll(async () => {
    pair = await createFederationPair();
    [remoteOnMisskey, remoteOnMilight] = await Promise.all([
      resolveMilightUserOnMisskey(pair.misskey.token, pair.milight.username),
      resolveMisskeyUserOnMilight(pair.milight.token, pair.misskey.username),
    ]);
  });

  test("Misskey follow is accepted by milight and Undo removes it", async () => {
    await misskeyApi(
      "following/create",
      { userId: remoteOnMisskey.id },
      pair.misskey.token,
    );
    await waitForMisskeyFollowState(
      pair.misskey,
      remoteOnMisskey.id,
      "isFollowing",
      true,
    );
    await waitForMilightFollowState(
      pair.milight,
      remoteOnMilight.id,
      "isFollowed",
      true,
    );
    const followed = await waitForMilightNotification(
      pair.milight,
      (notification) =>
        notification.type === "follow" &&
        notification.user?.username === pair.misskey.username &&
        notification.user?.host === "misskey.test",
      "milight follow notification from Misskey",
    );
    expect(followed.user.username).toBe(pair.misskey.username);

    await misskeyApi(
      "following/delete",
      { userId: remoteOnMisskey.id },
      pair.misskey.token,
    );
    await waitForMisskeyFollowState(
      pair.misskey,
      remoteOnMisskey.id,
      "isFollowing",
      false,
    );
    await waitForMilightFollowState(
      pair.milight,
      remoteOnMilight.id,
      "isFollowed",
      false,
    );
  });

  test("milight follow is accepted by Misskey and Undo removes it", async () => {
    await milightApi(
      "following/create",
      { userId: remoteOnMilight.id },
      pair.milight.token,
    );
    await waitForMilightFollowState(
      pair.milight,
      remoteOnMilight.id,
      "isFollowing",
      true,
    );
    await waitForMisskeyFollowState(
      pair.misskey,
      remoteOnMisskey.id,
      "isFollowed",
      true,
    );
    const accepted = await waitForMilightNotification(
      pair.milight,
      (notification) =>
        notification.type === "followRequestAccepted" &&
        notification.user?.username === pair.misskey.username &&
        notification.user?.host === "misskey.test",
      "milight followRequestAccepted notification from Misskey",
    );
    expect(accepted.user.username).toBe(pair.misskey.username);

    await milightApi(
      "following/delete",
      { userId: remoteOnMilight.id },
      pair.milight.token,
    );
    await waitForMilightFollowState(
      pair.milight,
      remoteOnMilight.id,
      "isFollowing",
      false,
    );
    await waitForMisskeyFollowState(
      pair.misskey,
      remoteOnMisskey.id,
      "isFollowed",
      false,
    );

    // The pair is left with no follow relationship for later assertions.
    const relation = await waitForMilightFollowState(
      pair.milight,
      remoteOnMilight.id,
      "isFollowing",
      false,
    );
    expect(relation.isFollowed).toBe(false);
  });
});
