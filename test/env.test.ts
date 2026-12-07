import { describe, expect, it } from "vite-plus/test";

import type { Env } from "../src/env.ts";
import { resolveOrigin } from "../src/lib/origin.ts";

describe("resolveOrigin", () => {
  it("uses INSTANCE_ORIGIN and removes trailing slashes", () => {
    const env = { INSTANCE_ORIGIN: "https://example.com/" } as Env;
    expect(resolveOrigin(env)).toBe("https://example.com");
  });

  it("falls back to the request origin", () => {
    const request = new Request("https://fediverse.example/users/alice");
    expect(resolveOrigin({} as Env, request)).toBe("https://fediverse.example");
  });

  it("falls back to localhost when there is no request", () => {
    expect(resolveOrigin({} as Env)).toBe("http://localhost:8787");
  });
});
