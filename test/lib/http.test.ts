import { describe, expect, it } from "vite-plus/test";

import {
  numberValue,
  optionalString,
  splitStringValues,
  stringArrayValue,
  stringValue,
} from "../../src/lib/http.ts";

describe("stringValue", () => {
  it("trims strings and rejects empty values", () => {
    expect(stringValue({ name: "  alice  " }, "name")).toBe("alice");
    expect(stringValue({ name: "   " }, "name")).toBeNull();
    expect(stringValue({ name: 1 }, "name")).toBeNull();
    expect(stringValue({}, "name")).toBeNull();
  });
});

describe("optionalString", () => {
  it("keeps whitespace and rejects non-strings", () => {
    expect(optionalString({ name: "  alice  " }, "name")).toBe("  alice  ");
    expect(optionalString({ name: 1 }, "name")).toBeNull();
    expect(optionalString({}, "name")).toBeNull();
  });
});

describe("stringArrayValue", () => {
  it("flattens strings and arrays", () => {
    expect(stringArrayValue({ value: "a" }, "value")).toEqual(["a"]);
    expect(stringArrayValue({ value: ["a", "b"] }, "value")).toEqual([
      "a",
      "b",
    ]);
    expect(stringArrayValue({ value: ["a", 1, "b"] }, "value")).toEqual([
      "a",
      "b",
    ]);
    expect(stringArrayValue({}, "value")).toEqual([]);
  });
});

describe("splitStringValues", () => {
  it("collects aliases and splits on whitespace or commas", () => {
    expect(
      splitStringValues(
        {
          redirect_uris: "https://a.example, https://b.example",
          redirect_uri: ["https://c.example"],
        },
        ["redirect_uris", "redirect_uris[]", "redirect_uri"],
      ),
    ).toEqual(["https://a.example", "https://b.example", "https://c.example"]);
  });

  it("drops empty fragments", () => {
    expect(splitStringValues({ value: " a, , b " }, ["value"])).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("numberValue", () => {
  it("reads numbers and numeric strings", () => {
    expect(numberValue({ limit: 20 }, "limit")).toBe(20);
    expect(numberValue({ limit: "20" }, "limit")).toBe(20);
    expect(numberValue({ limit: "nope" }, "limit")).toBeNull();
    expect(numberValue({}, "limit")).toBeNull();
  });
});
