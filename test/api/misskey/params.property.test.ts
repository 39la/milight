import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  parseNoteId,
  parsePagination,
  parseUserRef,
  parseVisibility,
} from "../../../src/api/misskey/params.ts";
import { misskeyVisibility } from "../../../src/api/misskey/serializers.ts";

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

describe("parseVisibility (property)", () => {
  const VISIBILITIES = ["public", "unlisted", "followers", "direct"] as const;

  it("round-trips the server visibility through Misskey's vocabulary", () => {
    fc.assert(
      fc.property(fc.constantFrom(...VISIBILITIES), (visibility) => {
        expect(parseVisibility(misskeyVisibility(visibility))).toBe(visibility);
      }),
    );
  });

  it("returns undefined for null and the empty string", () => {
    expect(parseVisibility(null)).toBeUndefined();
    expect(parseVisibility("")).toBeUndefined();
  });

  it("rejects unknown and non-exact visibility strings", () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        fc.pre(
          value !== "" &&
            value !== "public" &&
            value !== "home" &&
            value !== "followers" &&
            value !== "specified",
        );
        expect(parseVisibility(value)).toBe("invalid");
      }),
    );
  });
});

describe("parsePagination (property, explicit bounds)", () => {
  it("clamps an integer limit into the requested range", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -1_000_000, max: 1_000_000 }),
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 1, max: 200 }),
        (limit, fallback, max) => {
          const result = parsePagination({ limit }, fallback, max);
          expect(result.limit).toBeGreaterThanOrEqual(1);
          expect(result.limit).toBeLessThanOrEqual(max);
          expect(result.limit).toBe(
            Math.min(Math.max(Math.floor(limit), 1), max),
          );
        },
      ),
    );
  });

  it("uses the fallback for values that are not integer-like", () => {
    for (const limit of [null, undefined, true, [], {}, "1.5", " 1", "-1"]) {
      expect(parsePagination({ limit }, 7, 40).limit).toBe(7);
    }
  });

  it("passes valid cursors through and drops invalid ones", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 128 }),
        fc.string({ minLength: 1, maxLength: 128 }),
        (untilId, sinceId) => {
          const result = parsePagination({ untilId, sinceId });
          expect(result.maxId).toBe(untilId);
          expect(result.sinceId).toBe(sinceId);
        },
      ),
    );

    expect(parsePagination({ untilId: "", sinceId: "" })).toEqual({
      limit: 10,
      maxId: undefined,
      sinceId: undefined,
      sinceDate: undefined,
      untilDate: undefined,
      ascending: false,
    });
    expect(
      parsePagination({
        untilId: "x".repeat(129),
        sinceId: "x".repeat(129),
      }),
    ).toEqual({
      limit: 10,
      maxId: undefined,
      sinceId: undefined,
      sinceDate: undefined,
      untilDate: undefined,
      ascending: false,
    });
  });
});

describe("parseUserRef (property, host normalization)", () => {
  it("normalizes a missing or null host to null", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.constantFrom(null, undefined),
        (username, host) => {
          expect(parseUserRef({ username, host })).toEqual({
            username,
            host: null,
          });
        },
      ),
    );
  });

  it("keeps a string host as-is", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1 }),
        fc.string(),
        (username, host) => {
          expect(parseUserRef({ username, host })).toEqual({ username, host });
        },
      ),
    );
  });
});

describe("parseNoteId (property, id bounds)", () => {
  it("accepts non-empty ids up to 128 characters", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1, maxLength: 128 }), (noteId) => {
        expect(parseNoteId({ noteId })).toBe(noteId);
      }),
    );
  });

  it("rejects empty and overlong ids", () => {
    expect(parseNoteId({ noteId: "" })).toBeNull();
    expect(parseNoteId({ noteId: "x".repeat(129) })).toBeNull();
  });
});
