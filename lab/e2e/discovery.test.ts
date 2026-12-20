// SPDX-License-Identifier: AGPL-3.0-or-later

import { beforeAll, describe, expect, test } from "vitest";

import {
  type FederationPair,
  MISSKEY,
  MILIGHT,
  createFederationPair,
  resolveMilightUserOnMisskey,
  resolveMisskeyUserOnMilight,
  type Json,
} from "./lab.ts";

describe("L4 lab discovery", () => {
  let pair: FederationPair;
  let remoteOnMilight: Json;
  let remoteOnMisskey: { id: string; user: Json };

  beforeAll(async () => {
    pair = await createFederationPair();
    [remoteOnMilight, remoteOnMisskey] = await Promise.all([
      resolveMisskeyUserOnMilight(pair.milight.token, pair.misskey.username),
      resolveMilightUserOnMisskey(pair.misskey.token, pair.milight.username),
    ]);
  });

  test("milight resolves a Misskey actor through WebFinger", () => {
    expect(remoteOnMilight.id).toBeTruthy();
    expect(remoteOnMilight.username).toBe(pair.misskey.username);
    expect(remoteOnMilight.host).toBe("misskey.test");
    expect(remoteOnMilight.uri).toBe(`${MISSKEY}/users/${pair.misskey.id}`);
  });

  test("Misskey resolves a milight actor through ActivityPub lookup", () => {
    expect(remoteOnMisskey.id).toBeTruthy();
    expect(remoteOnMisskey.user.username).toBe(pair.milight.username);
    expect(remoteOnMisskey.user.host).toBe("milight.test");
    expect(remoteOnMisskey.user.uri).toBe(
      `${MILIGHT}/users/${pair.milight.username}`,
    );
  });

  test("both nodes publish WebFinger self links for their actors", async () => {
    const cases = [
      {
        host: "misskey.test",
        username: pair.misskey.username,
        actorUri: `${MISSKEY}/users/${pair.misskey.id}`,
      },
      {
        host: "milight.test",
        username: pair.milight.username,
        actorUri: `${MILIGHT}/users/${pair.milight.username}`,
      },
    ];
    for (const entry of cases) {
      const resource = `acct:${entry.username}@${entry.host}`;
      const response = await fetch(
        `https://${entry.host}/.well-known/webfinger?resource=${encodeURIComponent(resource)}`,
        { headers: { accept: "application/jrd+json" } },
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "application/jrd+json",
      );
      const jrd = (await response.json()) as Json;
      expect(jrd.subject).toBe(resource);
      const self = (jrd.links as Json[]).find((link) => link.rel === "self");
      expect(self?.href).toBe(entry.actorUri);
      expect(String(self?.type)).toContain("application/activity+json");
    }
  });
});
