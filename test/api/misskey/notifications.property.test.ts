import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { notificationTypesForClient } from "../../../src/api/misskey/notifications.ts";

const CLIENT_NAMES = [
  "reaction",
  "favourite",
  "renote",
  "follow",
  "mention",
  "reply",
  "quote",
  "receiveFollowRequest",
  "followRequestAccepted",
] as const;
const STORED_TYPES = [
  "reaction",
  "favourite",
  "reblog",
  "follow",
  "mention",
  "reply",
  "quote",
  "receiveFollowRequest",
  "followRequestAccepted",
] as const;

describe("notificationTypesForClient (property)", () => {
  it("returns unique stored types for any subset of client names", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...CLIENT_NAMES), { maxLength: 7 }),
        (names) => {
          const result = notificationTypesForClient(names);
          expect(new Set(result).size).toBe(result.length);
          expect(result.every((type) => STORED_TYPES.includes(type))).toBe(
            true,
          );
        },
      ),
    );
  });

  it("maps favourite and reaction to both stored types", () => {
    fc.assert(
      fc.property(fc.constantFrom("favourite", "reaction"), (name) => {
        const result = notificationTypesForClient([name]);
        expect(result).toContain("reaction");
        expect(result).toContain("favourite");
      }),
    );
  });

  it("maps renote to reblog", () => {
    expect(notificationTypesForClient(["renote"])).toEqual(["reblog"]);
  });

  it("keeps the types that exist locally", () => {
    for (const name of ["follow", "mention", "reply", "quote"] as const) {
      expect(notificationTypesForClient([name])).toEqual([name]);
    }
  });

  it("ignores unknown names without adding output", () => {
    fc.assert(
      fc.property(fc.array(fc.string()), (names) => {
        const result = notificationTypesForClient(names);
        expect(result.every((type) => STORED_TYPES.includes(type))).toBe(true);
      }),
    );
    expect(notificationTypesForClient(["unknown", "future-type"])).toEqual([]);
  });
});
