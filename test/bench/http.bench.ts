import { describe, test } from "vite-plus/test";

import {
  bearerToken,
  booleanValue,
  numberValue,
  optionalString,
  splitStringValues,
  stringValue,
} from "../../src/lib/http.ts";

const values = {
  name: "  alice  ",
  empty: "   ",
  limit: "20",
  enabled: "true",
  tags: ["alpha", "beta", " gamma "],
};
const request = new Request("http://localhost/api", {
  headers: { authorization: "Bearer secret-token" },
});

describe("http helpers", () => {
  test("stringValue", async ({ bench }) => {
    await bench("stringValue", () => {
      stringValue(values, "name");
    }).run({ time: 500, warmupTime: 100 });
  });

  test("optionalString", async ({ bench }) => {
    await bench("optionalString", () => {
      optionalString(values, "empty");
    }).run({ time: 500, warmupTime: 100 });
  });

  test("numberValue", async ({ bench }) => {
    await bench("numberValue", () => {
      numberValue(values, "limit");
    }).run({ time: 500, warmupTime: 100 });
  });

  test("booleanValue", async ({ bench }) => {
    await bench("booleanValue", () => {
      booleanValue(values.enabled);
    }).run({ time: 500, warmupTime: 100 });
  });

  test("splitStringValues", async ({ bench }) => {
    await bench("splitStringValues", () => {
      splitStringValues(values, ["tags"]);
    }).run({ time: 500, warmupTime: 100 });
  });

  test("bearerToken", async ({ bench }) => {
    await bench("bearerToken", () => {
      bearerToken(request);
    }).run({ time: 500, warmupTime: 100 });
  });
});
