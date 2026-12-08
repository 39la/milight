import { ulid } from "ulid";
import { describe, test } from "vite-plus/test";

import {
  parseNoteId,
  parsePagination,
  parseUserRef,
  parseVisibility,
} from "../../src/api/misskey/params.ts";

const pagination = {
  limit: "20",
  untilId: ulid(),
  sinceId: ulid(),
};
const userRef = { username: "alice", host: null };
const noteId = { noteId: ulid() };

describe("misskey params", () => {
  test("parsePagination", async ({ bench }) => {
    await bench("parsePagination", () => {
      parsePagination(pagination);
    }).run({ time: 500, warmupTime: 100 });
  });

  test("parseUserRef", async ({ bench }) => {
    await bench("parseUserRef", () => {
      parseUserRef(userRef);
    }).run({ time: 500, warmupTime: 100 });
  });

  test("parseNoteId", async ({ bench }) => {
    await bench("parseNoteId", () => {
      parseNoteId(noteId);
    }).run({ time: 500, warmupTime: 100 });
  });

  test("parseVisibility", async ({ bench }) => {
    await bench("parseVisibility", () => {
      parseVisibility("followers");
    }).run({ time: 500, warmupTime: 100 });
  });
});
