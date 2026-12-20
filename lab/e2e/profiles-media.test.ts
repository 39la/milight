// SPDX-License-Identifier: AGPL-3.0-or-later

import { deflateSync } from "node:zlib";

import { describe, expect, test } from "vitest";

import {
  MILIGHT,
  MISSKEY,
  type Json,
  createFederationPair,
  misskeyApi,
  misskeyTimeline,
  milightApi,
  milightTimeline,
  rawApi,
  resolveMilightUserOnMisskey,
  resolveMisskeyUserOnMilight,
  waitFor,
  waitForMilightFollowState,
  waitForMisskeyFollowState,
} from "./lab.ts";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([len, typed, crc]);
}

function makePng(
  width: number,
  height: number,
  rgb: [number, number, number],
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const offset = y * (width * 3 + 1);
    raw[offset] = 0;
    for (let x = 0; x < width; x++) {
      raw[offset + 1 + x * 3] = rgb[0];
      raw[offset + 2 + x * 3] = rgb[1];
      raw[offset + 3 + x * 3] = rgb[2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function upload(
  origin: string,
  token: string,
  bytes: Buffer,
  filename: string,
  extra: Record<string, string> = {},
): Promise<Json> {
  const form = new FormData();
  form.append("i", token);
  for (const [key, value] of Object.entries(extra)) form.append(key, value);
  form.append("file", new Blob([bytes], { type: "image/png" }), filename);
  const response = await fetch(`${origin}/api/drive/files/create`, {
    method: "POST",
    body: form,
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(
      `upload failed: HTTP ${response.status} ${text.slice(0, 300)}`,
    );
  }
  return JSON.parse(text) as Json;
}

describe("L4 lab profile updates, avatars, and media metadata", () => {
  test("propagates profile and avatar changes both ways and preserves alt text on attachments", async () => {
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

    const mlAvatar = await upload(
      MILIGHT,
      pair.milight.token,
      makePng(48, 48, [240, 120, 40]),
      "ml_avatar.png",
      { name: "ml_avatar.png" },
    );
    const mkAvatar = await upload(
      MISSKEY,
      pair.misskey.token,
      makePng(48, 48, [40, 180, 120]),
      "mk_avatar.png",
      { name: "mk_avatar.png" },
    );

    const mkAvatarBasename = new URL(String(mkAvatar.url)).pathname
      .split("/")
      .filter(Boolean)
      .at(-1)!;
    const mlAvatarBasename = new URL(String(mlAvatar.url)).pathname
      .split("/")
      .filter(Boolean)
      .at(-1)!;
    const mkUpdate = await rawApi(
      MISSKEY,
      "i/update",
      {
        name: "Misskey Renamed",
        description: "bio from Misskey",
        avatarId: mkAvatar.id,
      },
      pair.misskey.token,
    );
    expect(mkUpdate.status).toBe(200);
    const mlView = await waitFor(
      "Milight sees Misskey profile update",
      async () => {
        const view = await milightApi(
          "users/show",
          { username: pair.misskey.username, host: "misskey.test" },
          pair.milight.token,
        );
        return view.name === "Misskey Renamed" &&
          view.description === "bio from Misskey" &&
          typeof view.avatarUrl === "string" &&
          view.avatarUrl.includes(mkAvatarBasename)
          ? view
          : null;
      },
    );
    expect(mlView.name).toBe("Misskey Renamed");
    expect(mlView.description).toBe("bio from Misskey");
    expect(String(mlView.avatarUrl)).toContain(mkAvatarBasename);

    const mlUpdate = await rawApi(
      MILIGHT,
      "i/update",
      {
        name: "Milight Renamed",
        description: "bio from milight",
        avatarId: mlAvatar.id,
      },
      pair.milight.token,
    );
    expect(mlUpdate.status).toBe(200);
    const mkView = await waitFor(
      "Misskey sees Milight profile update",
      async () => {
        const view = await misskeyApi(
          "users/show",
          { userId: remoteOnMisskey.id },
          pair.misskey.token,
        );
        return view.name === "Milight Renamed" &&
          view.description === "bio from milight" &&
          typeof view.avatarUrl === "string" &&
          view.avatarUrl.includes(mlAvatarBasename)
          ? view
          : null;
      },
    );
    expect(mkView.name).toBe("Milight Renamed");
    expect(mkView.description).toBe("bio from milight");
    expect(String(mkView.avatarUrl)).toContain(mlAvatarBasename);

    // Milight -> Misskey media attachment: alt text travels as AP Image.name.
    const mlFile = await upload(
      MILIGHT,
      pair.milight.token,
      makePng(64, 48, [30, 150, 200]),
      "ml_photo.png",
      { name: "ml_photo.png", comment: "alt text from milight" },
    );
    const mlMarker = `photo-from-milight-${crypto.randomUUID()}`;
    const mlNote = await milightApi(
      "notes/create",
      { text: `photo ${mlMarker}`, fileIds: [mlFile.id] },
      pair.milight.token,
    );
    const mlFiles = mlNote.createdNote.files as Json[];
    expect(mlFiles[0]?.comment).toBe("alt text from milight");
    expect(mlFiles[0]?.name).toBe("ml_photo.png");
    expect(Number(mlFiles[0]?.size)).toBeGreaterThan(0);

    const mkMediaNote = await waitFor(
      "Misskey receives Milight attachment",
      async () => {
        const timeline = await misskeyTimeline(pair.misskey);
        return (
          timeline.find(
            (note) =>
              typeof note.text === "string" && note.text.includes(mlMarker),
          ) ?? null
        );
      },
    );
    const mkFiles = mkMediaNote.files as Json[];
    expect(mkFiles[0]?.comment).toBe("alt text from milight");
    expect(String(mkFiles[0]?.name)).toMatch(/\.png$/);

    // Misskey -> Milight media attachment: alt is comment, filename is derived.
    const mkFile = await upload(
      MISSKEY,
      pair.misskey.token,
      makePng(40, 30, [200, 120, 20]),
      "mk_photo.png",
      { name: "mk_photo.png", comment: "alt text from misskey" },
    );
    const mkMarker = `photo-from-misskey-${crypto.randomUUID()}`;
    await misskeyApi(
      "notes/create",
      { text: `photo ${mkMarker}`, fileIds: [mkFile.id] },
      pair.misskey.token,
    );
    const mlMediaNote = await waitFor(
      "Milight receives Misskey attachment",
      async () => {
        const timeline = await milightTimeline(pair.milight);
        return (
          timeline.find(
            (note) =>
              typeof note.text === "string" && note.text.includes(mkMarker),
          ) ?? null
        );
      },
    );
    const files = mlMediaNote.files as Json[];
    const mkBasename = new URL(String(mkFile.url)).pathname
      .split("/")
      .filter(Boolean)
      .at(-1);
    expect(files[0]?.name).toBe(`${mkBasename}.png`);
    expect(files[0]?.comment).toBe("alt text from misskey");
    expect(files[0]?.size).toBe(0);
    expect(files[0]?.properties).toEqual({ width: 40, height: 30 });

    const statusResponse = await fetch(
      `${MILIGHT}/api/v1/statuses/${mlMediaNote.id}`,
      { headers: { authorization: `Bearer ${pair.milight.token}` } },
    );
    expect(statusResponse.status).toBe(200);
    const status = (await statusResponse.json()) as {
      media_attachments: Array<{ description: string | null }>;
    };
    expect(status.media_attachments[0]?.description).toBe(
      "alt text from misskey",
    );
  }, 90_000);

  test("refreshes a cached remote user through federation/update-remote-user", async () => {
    const pair = await createFederationPair();
    const remoteOnMilight = await resolveMisskeyUserOnMilight(
      pair.milight.token,
      pair.misskey.username,
    );
    expect(remoteOnMilight.name).toBe(pair.misskey.username);

    // No follow relationship: Misskey has no remote follower, so this update
    // does not deliver Update(Person); Milight's cached copy stays stale.
    const updated = await rawApi(
      MISSKEY,
      "i/update",
      { name: "Refreshed Remote Name", description: "refreshed remote bio" },
      pair.misskey.token,
    );
    expect(updated.status).toBe(200);
    const before = await milightApi(
      "users/show",
      { userId: remoteOnMilight.id },
      pair.milight.token,
    );
    expect(before.name).toBe(pair.misskey.username);

    const refresh = await rawApi(
      MILIGHT,
      "federation/update-remote-user",
      { userId: remoteOnMilight.id },
      pair.milight.token,
    );
    expect(refresh.status).toBe(204);
    const refreshed = await waitFor(
      "Milight refreshes remote user from its Actor document",
      async () => {
        const view = await milightApi(
          "users/show",
          { userId: remoteOnMilight.id },
          pair.milight.token,
        );
        return view.name === "Refreshed Remote Name" &&
          view.description === "refreshed remote bio"
          ? view
          : null;
      },
    );
    expect(refreshed.name).toBe("Refreshed Remote Name");
    expect(refreshed.description).toBe("refreshed remote bio");

    const local = await rawApi(
      MILIGHT,
      "federation/update-remote-user",
      { userId: pair.milight.id },
      pair.milight.token,
    );
    expect(local.status).toBe(400);
    expect((local.body as { error?: { code?: string } }).error?.code).toBe(
      "INVALID_PARAM",
    );
    const missing = await rawApi(
      MILIGHT,
      "federation/update-remote-user",
      { userId: "01MA0000000000000000000000" },
      pair.milight.token,
    );
    expect(missing.status).toBe(404);
    expect((missing.body as { error?: { code?: string } }).error?.code).toBe(
      "NO_SUCH_USER",
    );
  }, 60_000);
});
