// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeAll, describe, expect, test } from "vitest";

import {
  MILIGHT,
  type FederationPair,
  type Json,
  createFederationPair,
  misskeyApi,
  milightApi,
  resolveMilightUserOnMisskey,
  resolveMisskeyUserOnMilight,
  waitForMilightFollowState,
  waitForMilightNotification,
  waitForMisskeyFollowState,
  waitForMisskeyTimelineText,
} from "./lab.ts";

async function mastodonNotifications(
  user: FederationPair["milight"],
  query = "",
): Promise<Json[]> {
  const response = await fetch(`${MILIGHT}/api/v1/notifications${query}`, {
    headers: { authorization: `Bearer ${user.token}` },
  });
  if (response.status !== 200) {
    throw new Error(
      `Mastodon notifications${query} failed: HTTP ${response.status} ${await response.text()}`,
    );
  }
  return (await response.json()) as Json[];
}

describe("L4 lab notifications from federated Misskey events", () => {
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
    await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "follow" &&
        item.user?.username === pair.misskey.username &&
        item.user?.host === "misskey.test",
      "milight follow notification from Misskey",
    );
    await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "followRequestAccepted" &&
        item.user?.username === pair.misskey.username &&
        item.user?.host === "misskey.test",
      "milight followRequestAccepted notification from Misskey",
    );

    const text = `notification target ${crypto.randomUUID()}`;
    noteOnMilight = (
      await milightApi("notes/create", { text }, pair.milight.token)
    ).createdNote as Json;
    noteOnMisskey = await waitForMisskeyTimelineText(pair.misskey, text);
  });

  test("milight exposes Mastodon-compatible types and filters for federated notifications", async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const replyText = `notification reply ${suffix}`;
    const quoteText = `notification quote ${suffix}`;
    const mentionText = `@${pair.milight.username}@milight.test notification mention ${suffix}`;

    await Promise.all([
      misskeyApi(
        "notes/create",
        { text: replyText, replyId: noteOnMisskey.id },
        pair.misskey.token,
      ),
      misskeyApi(
        "notes/create",
        { text: quoteText, renoteId: noteOnMisskey.id },
        pair.misskey.token,
      ),
      misskeyApi("notes/create", { text: mentionText }, pair.misskey.token),
      misskeyApi(
        "notes/reactions/create",
        { noteId: noteOnMisskey.id, reaction: "🎉" },
        pair.misskey.token,
      ),
      misskeyApi(
        "notes/create",
        { renoteId: noteOnMisskey.id },
        pair.misskey.token,
      ),
    ]);

    await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "reply" &&
        item.note?.text === replyText &&
        item.user?.username === pair.misskey.username,
      "milight reply notification from Misskey",
    );
    await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "quote" &&
        item.note?.text?.startsWith(quoteText) === true &&
        item.user?.username === pair.misskey.username,
      "milight quote notification from Misskey",
    );
    await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "mention" &&
        item.note?.text?.includes(`notification mention ${suffix}`) === true &&
        item.user?.username === pair.misskey.username,
      "milight mention notification from Misskey",
    );
    await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "reaction" &&
        item.reaction === "🎉" &&
        item.user?.username === pair.misskey.username,
      "milight reaction notification from Misskey",
    );
    await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "renote" &&
        item.note?.id === noteOnMilight.id &&
        item.user?.username === pair.misskey.username,
      "milight renote notification from Misskey",
    );

    const all = await mastodonNotifications(pair.milight);
    expect(
      all.map((item) => String(item.type)).sort((a, b) => a.localeCompare(b)),
    ).toEqual([
      "favourite",
      "follow",
      "mention",
      "mention",
      "mention",
      "reblog",
    ]);
    expect(
      all.every((item) => item.account?.username === pair.misskey.username),
    ).toBe(true);

    const mentions = await mastodonNotifications(
      pair.milight,
      "?types[]=mention",
    );
    expect(mentions).toHaveLength(3);
    expect(mentions.every((item) => item.type === "mention")).toBe(true);
    expect(mentions.every((item) => item.status != null)).toBe(true);

    const favourites = await mastodonNotifications(
      pair.milight,
      "?types[]=favourite",
    );
    expect(favourites).toHaveLength(1);
    expect(favourites[0]?.type).toBe("favourite");
    expect(favourites[0]?.status?.id).toBe(noteOnMilight.id);

    const follows = await mastodonNotifications(
      pair.milight,
      "?types[]=follow",
    );
    expect(follows).toHaveLength(1);
    expect(follows[0]?.type).toBe("follow");
    expect(follows[0]?.status).toBeNull();

    expect(await mastodonNotifications(pair.milight, "?types[]=bogus")).toEqual(
      [],
    );

    const unreadResponse = await fetch(
      `${MILIGHT}/api/v1/notifications/unread_count`,
      { headers: { authorization: `Bearer ${pair.milight.token}` } },
    );
    expect(unreadResponse.status).toBe(200);
    const unread = (await unreadResponse.json()) as { count: number };
    // followRequestAccepted has no Mastodon notification type and is excluded.
    expect(unread.count).toBe(6);

    // The Misskey API still has its own vocabulary, including followRequestAccepted.
    const storage = (await milightApi(
      "i/notifications",
      { limit: 50, markAsRead: false },
      pair.milight.token,
    )) as unknown as Json[];
    const storageTypes = storage.map((item) => item.type);
    expect(storageTypes).toContain("followRequestAccepted");
    expect(storageTypes.filter((type) => type === "mention")).toHaveLength(1);
    expect(storageTypes.filter((type) => type === "reply")).toHaveLength(1);
    expect(storageTypes.filter((type) => type === "quote")).toHaveLength(1);
  });
});
