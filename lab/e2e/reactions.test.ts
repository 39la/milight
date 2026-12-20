// SPDX-License-Identifier: AGPL-3.0-or-later

import { deflateSync } from "node:zlib";
import { beforeAll, describe, expect, test } from "vitest";

import {
  MISSKEY,
  MILIGHT,
  type FederationPair,
  type Json,
  createFederationPair,
  misskeyAdminToken,
  misskeyApi,
  milightApi,
  resolveMilightUserOnMisskey,
  resolveMisskeyUserOnMilight,
  waitFor,
  waitForMilightFollowState,
  waitForMilightNotification,
  waitForMisskeyFollowState,
  waitForMisskeyTimelineText,
} from "./lab.ts";

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
}

function makePng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 3] = 80;
      raw[row + 2 + x * 3] = 160;
      raw[row + 3 + x * 3] = 220;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

async function uploadEmojiToMisskey(): Promise<Json> {
  const form = new FormData();
  form.append("i", misskeyAdminToken());
  form.append(
    "file",
    new Blob([makePng(24, 24)], { type: "image/png" }),
    "e2e_emoji.png",
  );
  const response = await fetch(`${MISSKEY}/api/drive/files/create`, {
    method: "POST",
    body: form,
  });
  const body = (await response.json()) as Json;
  if (!response.ok) {
    throw new Error(
      `Misskey emoji upload failed: HTTP ${response.status} ${JSON.stringify(body)}`,
    );
  }
  return body;
}

describe("L4 lab reactions from Misskey", () => {
  let pair: FederationPair;
  let remoteOnMisskey: { id: string; user: Json };
  let remoteOnMilight: Json;
  let noteOnMilight: Json;
  let noteOnMisskey: Json;

  beforeAll(async () => {
    pair = await createFederationPair();
    [remoteOnMisskey, remoteOnMilight] = await Promise.all([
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
    const text = `reaction target ${crypto.randomUUID()}`;
    noteOnMilight = (
      await milightApi("notes/create", { text }, pair.milight.token)
    ).createdNote as Json;
    noteOnMisskey = await waitForMisskeyTimelineText(pair.misskey, text);
  });

  test("a Misskey unicode reaction is stored and removed on milight", async () => {
    await misskeyApi(
      "notes/reactions/create",
      { noteId: noteOnMisskey.id, reaction: "🎉" },
      pair.misskey.token,
    );

    const shown = await waitFor(
      "milight to expose the Misskey reaction",
      async () => {
        const note = await milightApi(
          "notes/show",
          { noteId: noteOnMilight.id },
          pair.milight.token,
        );
        return note.reactionCount === 1 && note.reactions?.["🎉"] === 1
          ? note
          : null;
      },
    );
    expect(shown.reactionCount).toBe(1);
    expect(shown.reactions).toEqual({ "🎉": 1 });

    const reactions = (await milightApi(
      "notes/reactions",
      { noteId: noteOnMilight.id, limit: 20 },
      pair.milight.token,
    )) as Json[];
    expect(
      reactions.some(
        (reaction) =>
          reaction.type === "🎉" &&
          reaction.user?.username === pair.misskey.username,
      ),
    ).toBe(true);

    const notification = await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "reaction" &&
        item.reaction === "🎉" &&
        item.user?.username === pair.misskey.username,
      "milight reaction notification with the real emoji",
    );
    expect(notification.note?.id).toBe(noteOnMilight.id);

    await misskeyApi(
      "notes/reactions/delete",
      { noteId: noteOnMisskey.id },
      pair.misskey.token,
    );
    await waitFor("milight to clear the removed reaction", async () => {
      const note = await milightApi(
        "notes/show",
        { noteId: noteOnMilight.id },
        pair.milight.token,
      );
      return !note.reactionCount || note.reactionCount === 0 ? true : null;
    });
  });

  test("a Misskey custom emoji reaction is stored with its image and removed on milight", async () => {
    const name = `e2eemo${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
    const file = await uploadEmojiToMisskey();
    const emoji = await misskeyApi(
      "admin/emoji/add",
      { name, fileId: file.id },
      misskeyAdminToken(),
    );
    expect(emoji.name).toBe(name);

    await misskeyApi(
      "notes/reactions/create",
      { noteId: noteOnMisskey.id, reaction: `:${name}:` },
      pair.misskey.token,
    );

    const shown = await waitFor(
      "milight to expose the Misskey custom emoji reaction",
      async () => {
        const note = await milightApi(
          "notes/show",
          { noteId: noteOnMilight.id },
          pair.milight.token,
        );
        return note.reactionCount === 1 &&
          note.reactions?.[`:${name}@misskey.test:`] === 1
          ? note
          : null;
      },
    );
    expect(shown.reactionEmojis?.[`${name}@misskey.test`]).toBe(emoji.url);

    const proxied = await fetch(
      `${MILIGHT}/proxy/image.webp?url=${encodeURIComponent(String(emoji.url))}&emoji=1`,
    );
    expect(proxied.status).toBe(200);
    expect(proxied.headers.get("content-type")).toBe("image/png");
    expect((await proxied.arrayBuffer()).byteLength).toBeGreaterThan(0);

    const notification = await waitForMilightNotification(
      pair.milight,
      (item) =>
        item.type === "reaction" &&
        item.reaction === `:${name}@misskey.test:` &&
        item.user?.username === pair.misskey.username,
      "milight custom emoji reaction notification",
    );
    expect(notification.note?.id).toBe(noteOnMilight.id);

    await misskeyApi(
      "notes/reactions/delete",
      { noteId: noteOnMisskey.id },
      pair.misskey.token,
    );
    await waitFor(
      "milight to clear the removed custom emoji reaction",
      async () => {
        const note = await milightApi(
          "notes/show",
          { noteId: noteOnMilight.id },
          pair.milight.token,
        );
        return !note.reactionCount || note.reactionCount === 0 ? true : null;
      },
    );
  });
});
