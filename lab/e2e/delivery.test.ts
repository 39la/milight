// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "vitest";

import {
  type Json,
  createFederationPair,
  misskeyAdminToken,
  misskeyApi,
  misskeyNotifications,
  milightApi,
  milightTimeline,
  resolveMilightUserOnMisskey,
  resolveMisskeyUserOnMilight,
  signUpMilightUser,
  waitFor,
  waitForMilightFollowState,
  waitForMisskeyFollowState,
} from "./lab.ts";

describe("L4 lab outbound and inbound note references", () => {
  test("delivers replies, mentions, and direct notes to a non-follower", async () => {
    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    const milightUser = await signUpMilightUser(`nofol_${suffix}`);
    const bobUsername = `mkbob_${suffix}`;
    const bobCreated = await misskeyApi(
      "admin/accounts/create",
      { username: bobUsername, password: "lab-password-123" },
      misskeyAdminToken(),
    );
    const bob = {
      id: bobCreated.id as string,
      username: bobUsername,
      token: bobCreated.token as string,
    };

    const targetText = `bob target ${suffix}`;
    const bobNote = (
      await misskeyApi("notes/create", { text: targetText }, bob.token)
    ).createdNote as Json;
    // Resolve the target note on milight without creating any follow.
    const target = await milightApi(
      "ap/show",
      { uri: `https://misskey.test/notes/${bobNote.id}` },
      milightUser.token,
    );
    const targetOnMilight = target.object as Json;

    const replyText = `reply without follower ${crypto.randomUUID()}`;
    const reply = await milightApi(
      "notes/create",
      { text: replyText, replyId: targetOnMilight.id },
      milightUser.token,
    );
    expect(reply.createdNote.replyId).toBe(targetOnMilight.id);

    const mentionText = `@${bob.username}@misskey.test mention without follower ${crypto.randomUUID()}`;
    await milightApi("notes/create", { text: mentionText }, milightUser.token);

    const bobOnMilight = await resolveMisskeyUserOnMilight(
      milightUser.token,
      bob.username,
    );
    const directText = `direct without follower ${crypto.randomUUID()}`;
    const direct = await milightApi(
      "notes/create",
      {
        text: directText,
        visibility: "specified",
        visibleUserIds: [bobOnMilight.id],
      },
      milightUser.token,
    );
    expect(direct.createdNote.visibility).toBe("specified");

    await waitFor("Misskey Bob reply notification", async () =>
      (await misskeyNotifications(bob)).find(
        (n) => n.type === "reply" && n.note?.text === replyText,
      ),
    );
    await waitFor("Misskey Bob mention notification", async () =>
      (await misskeyNotifications(bob)).find(
        (n) => n.type === "mention" && n.note?.text === mentionText,
      ),
    );
    await waitFor("Misskey Bob direct notification", async () =>
      (await misskeyNotifications(bob)).find(
        (n) =>
          (n.type === "mention" || n.type === "reply") &&
          n.note?.text === directText,
      ),
    );

    // A direct note must not leak into the public timeline.
    const globalTimeline = (await misskeyApi(
      "notes/global-timeline",
      { limit: 30 },
      bob.token,
    )) as unknown as Json[];
    expect(globalTimeline.some((note) => note.text === directText)).toBe(false);
  }, 60_000);

  test("fetches uncached Announce and quote targets from Misskey", async () => {
    const pair = await createFederationPair();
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

    const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
    const bobUsername = `mkbob_${suffix}`;
    const bobCreated = await misskeyApi(
      "admin/accounts/create",
      { username: bobUsername, password: "lab-password-123" },
      misskeyAdminToken(),
    );
    const bob = {
      id: bobCreated.id as string,
      username: bobUsername,
      token: bobCreated.token as string,
    };
    const targetText = `uncached announce target ${suffix}`;
    const bobNote = (
      await misskeyApi("notes/create", { text: targetText }, bob.token)
    ).createdNote as Json;

    await misskeyApi(
      "notes/create",
      { renoteId: bobNote.id },
      pair.misskey.token,
    );
    const renote = await waitFor(
      "Milight timeline contains fetched renote",
      async () => {
        const timeline = await milightTimeline(pair.milight);
        return (
          timeline.find(
            (note) =>
              note.renote?.text === targetText &&
              note.user?.username === pair.misskey.username,
          ) ?? null
        );
      },
    );
    expect(renote.renote?.text).toBe(targetText);

    const quoteText = `quote uncached target ${suffix}`;
    await misskeyApi(
      "notes/create",
      { text: quoteText, renoteId: bobNote.id },
      pair.misskey.token,
    );
    const quote = await waitFor(
      "Milight timeline contains fetched quote",
      async () => {
        const timeline = await milightTimeline(pair.milight);
        return (
          timeline.find(
            (note) =>
              typeof note.text === "string" &&
              note.text.includes(quoteText) &&
              note.renoteId != null &&
              note.renote?.text === targetText,
          ) ?? null
        );
      },
    );
    expect(quote.renoteId).toBeTruthy();
    expect(quote.renote?.text).toBe(targetText);
  }, 60_000);
});
