import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  parseNoteId,
  parsePagination,
  parseUserRef,
} from "../../../src/api/misskey/params.ts";

describe("parsePagination (property)", () => {
  it("keeps limit in range", () => {
    fc.assert(
      fc.property(fc.anything(), (limit) => {
        const result = parsePagination({ limit });
        expect(result.limit).toBeGreaterThan(0);
        expect(result.limit).toBeLessThanOrEqual(100);
      }),
    );
  });
});

describe("parseUserRef (property)", () => {
  it("returns null or a ref with a non-empty identifier", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.anything()), (params) => {
        const ref = parseUserRef(params);
        if (ref == null) return;
        if ("userId" in ref) {
          expect(ref.userId).not.toBe("");
        } else {
          expect(ref.username).not.toBe("");
        }
      }),
    );
  });
});

describe("parseNoteId (property)", () => {
  it("returns null or a non-empty string", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const noteId = parseNoteId({ noteId: value });
        expect(noteId === null || noteId !== "").toBe(true);
      }),
    );
  });
});
