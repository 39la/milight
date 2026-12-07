import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  numberValue,
  optionalString,
  splitStringValues,
  stringArrayValue,
  stringValue,
} from "../../src/lib/http.ts";

describe("input readers (property)", () => {
  it("stringValue returns null or a trimmed non-empty string", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = stringValue({ value }, "value");
        if (result == null) return;
        expect(result).not.toBe("");
        expect(result).toBe(result.trim());
      }),
    );
  });

  it("optionalString returns only a string or null", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = optionalString({ value }, "value");
        expect(result === null || typeof result === "string").toBe(true);
      }),
    );
  });

  it("stringArrayValue contains only strings", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = stringArrayValue({ value }, "value");
        expect(result.every((item) => typeof item === "string")).toBe(true);
      }),
    );
  });

  it("splitStringValues never returns empty or untrimmed fragments", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = splitStringValues({ value }, ["value"]);
        expect(
          result.every((item) => item !== "" && item === item.trim()),
        ).toBe(true);
      }),
    );
  });

  it("numberValue returns a finite number or null", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const result = numberValue({ value }, "value");
        expect(result === null || Number.isFinite(result)).toBe(true);
      }),
    );
  });
});
