import fc from "fast-check";
import * as v from "valibot";
import { describe, expect, it } from "vite-plus/test";

import { MAX_NOTE_CHARS } from "../../../src/domain/posts.ts";
import {
  birthdaySchema,
  booleanParamSchema,
  emojiNameSchema,
  integerParamSchema,
  isValidReaction,
  misskeyIdSchema,
  noteCreateSchema,
  notePartialBulkSchema,
  noteVisibilitySchema,
  userChartSchema,
} from "../../../src/api/misskey/schemas.ts";

function success(schema: v.GenericSchema, value: unknown): boolean {
  return v.safeParse(schema, value).success;
}

const ID = fc.string({ minLength: 1, maxLength: 128 });

describe("misskeyIdSchema (property)", () => {
  it("accepts strings of 1..128 characters and rejects empty/overlong ids", () => {
    fc.assert(
      fc.property(ID, (id) => {
        expect(success(misskeyIdSchema, id)).toBe(true);
      }),
    );
    expect(success(misskeyIdSchema, "")).toBe(false);
    expect(success(misskeyIdSchema, "x".repeat(129))).toBe(false);
  });
});

describe("integerParamSchema (property)", () => {
  it("accepts integers and digit strings", () => {
    fc.assert(
      fc.property(fc.integer({ min: -1_000_000, max: 1_000_000 }), (value) => {
        const parsed = v.safeParse(integerParamSchema, value);
        expect(parsed.success).toBe(true);
        if (parsed.success) expect(parsed.output).toBe(value);
      }),
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }).map(String),
        (value) => {
          const parsed = v.safeParse(integerParamSchema, value);
          expect(parsed.success).toBe(true);
          if (parsed.success) expect(parsed.output).toBe(Number(value));
        },
      ),
    );
  });

  it("rejects floats, signed strings, and whitespace", () => {
    for (const value of [1.5, -1.5, "-1", "+1", " 1", "1 ", "", null, true]) {
      expect(success(integerParamSchema, value)).toBe(false);
    }
  });
});

describe("booleanParamSchema (property)", () => {
  it("normalizes Misskey's accepted boolean spellings", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(true, false, "true", "false", "1", "0"),
        (value) => {
          const parsed = v.safeParse(booleanParamSchema, value);
          expect(parsed.success).toBe(true);
          if (parsed.success) {
            expect(parsed.output).toBe(
              value === true || value === "true" || value === "1",
            );
          }
        },
      ),
    );
  });

  it("rejects other spellings and non-boolean values", () => {
    for (const value of ["TRUE", "False", "yes", "", 1, 0, null, undefined]) {
      expect(success(booleanParamSchema, value)).toBe(false);
    }
  });
});

describe("noteVisibilitySchema (property)", () => {
  const VISIBILITIES = ["public", "home", "followers", "specified"];

  it("accepts only Misskey's four note visibilities", () => {
    fc.assert(
      fc.property(fc.constantFrom(...VISIBILITIES), (value) => {
        expect(success(noteVisibilitySchema, value)).toBe(true);
      }),
    );

    fc.assert(
      fc.property(fc.string(), (value) => {
        fc.pre(!VISIBILITIES.includes(value));
        expect(success(noteVisibilitySchema, value)).toBe(false);
      }),
    );
  });
});

describe("noteCreateSchema (property)", () => {
  it("accepts non-empty text up to the instance limit", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,100}$/), (text) => {
        expect(success(noteCreateSchema, { text })).toBe(true);
      }),
    );
    expect(
      success(noteCreateSchema, { text: "a".repeat(MAX_NOTE_CHARS) }),
    ).toBe(true);
    expect(
      success(noteCreateSchema, { text: "a".repeat(MAX_NOTE_CHARS + 1) }),
    ).toBe(false);
  });

  it("requires text or renoteId, allowing whitespace only for a renote", () => {
    expect(success(noteCreateSchema, {})).toBe(false);
    expect(success(noteCreateSchema, { text: "" })).toBe(false);
    expect(success(noteCreateSchema, { text: "   " })).toBe(false);
    expect(success(noteCreateSchema, { text: "   ", renoteId: "note" })).toBe(
      true,
    );
    expect(success(noteCreateSchema, { renoteId: "note" })).toBe(true);
  });

  it("allows at most 16 file ids", () => {
    const ids = Array.from({ length: 16 }, (_, index) => `file-${index}`);
    expect(success(noteCreateSchema, { text: "x", fileIds: ids })).toBe(true);
    expect(
      success(noteCreateSchema, { text: "x", fileIds: [...ids, "file-16"] }),
    ).toBe(false);
  });

  it("rejects an unknown visibility", () => {
    expect(
      success(noteCreateSchema, { text: "x", visibility: "unknown" }),
    ).toBe(false);
  });
});

describe("isValidReaction (property)", () => {
  it("accepts a well-formed shortcode", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^:[a-zA-Z0-9_+-]{1,50}:$/), (reaction) => {
        expect(isValidReaction(reaction)).toBe(true);
      }),
    );
  });

  it("accepts pictographic reactions", () => {
    for (const reaction of ["👍", "❤️", "🎉", "🐱", "🇯🇵"]) {
      expect(isValidReaction(reaction)).toBe(true);
    }
  });

  it("rejects plain text, whitespace, and overlong values", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{1,80}$/), (reaction) => {
        expect(isValidReaction(reaction)).toBe(false);
      }),
    );
    for (const reaction of [
      "",
      " ",
      "a b",
      "a".repeat(101),
      ":bad shortcode:",
    ]) {
      expect(isValidReaction(reaction)).toBe(false);
    }
  });
});

describe("birthdaySchema (property)", () => {
  it("accepts exactly the real calendar dates", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1900, max: 2100 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 31 }),
        (year, month, day) => {
          const value = `${year.toString().padStart(4, "0")}-${month
            .toString()
            .padStart(2, "0")}-${day.toString().padStart(2, "0")}`;
          const date = new Date(Date.UTC(year, month - 1, day));
          const valid =
            date.getUTCFullYear() === year &&
            date.getUTCMonth() === month - 1 &&
            date.getUTCDate() === day;
          expect(success(birthdaySchema, value)).toBe(valid);
        },
      ),
    );
  });

  it("rejects malformed and impossible dates", () => {
    for (const value of [
      "2023-2-3",
      "2023-02-29",
      "2023-13-01",
      "2023-00-01",
    ]) {
      expect(success(birthdaySchema, value)).toBe(false);
    }
  });
});

describe("emojiNameSchema (property)", () => {
  it("accepts the Misskey emoji-name alphabet", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[a-zA-Z0-9_]{1,100}$/), (name) => {
        expect(success(emojiNameSchema, name)).toBe(true);
      }),
    );
  });

  it("rejects whitespace, punctuation, and overlong names", () => {
    for (const name of ["", "a b", "a-b", "a.b", "a".repeat(101), "émoji"]) {
      expect(success(emojiNameSchema, name)).toBe(false);
    }
  });
});

describe("notePartialBulkSchema (property)", () => {
  it("accepts 1..100 note ids", () => {
    fc.assert(
      fc.property(fc.array(ID, { minLength: 1, maxLength: 100 }), (noteIds) => {
        expect(success(notePartialBulkSchema, { noteIds })).toBe(true);
      }),
    );
  });

  it("rejects empty and oversized batches", () => {
    expect(success(notePartialBulkSchema, { noteIds: [] })).toBe(false);
    expect(
      success(notePartialBulkSchema, {
        noteIds: Array.from({ length: 101 }, (_, index) => `note-${index}`),
      }),
    ).toBe(false);
  });
});

describe("userChartSchema (property)", () => {
  it("accepts only day and hour spans", () => {
    fc.assert(
      fc.property(fc.constantFrom("day", "hour"), (span) => {
        expect(success(userChartSchema, { userId: "user", span })).toBe(true);
      }),
    );
    expect(success(userChartSchema, { userId: "user", span: "week" })).toBe(
      false,
    );
  });
});
