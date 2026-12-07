import { describe, expect, it } from "vite-plus/test";

import { app } from "../../src/app.ts";
import type { Env } from "../../src/env.ts";

/**
 * These tests pin the mount order documented in `docs/architecture.md`.
 * The handlers for the stubs do not touch D1 or Fedify, so an empty binding
 * object is enough.
 */
const env = {} as Env;

async function get(path: string): Promise<Response> {
  return await app.request(path, {}, env);
}

describe("API mount order", () => {
  it("routes /api/v1/* to the Mastodon facade", async () => {
    const response = await get("/api/v1/timelines/home");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      error: "The access token is invalid",
    });
  });

  it("routes /api/v2/* to the Mastodon facade", async () => {
    const response = await get("/api/v2/media");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it("keeps unknown /api/v1 paths in the Mastodon namespace", async () => {
    const response = await get("/api/v1/unknown");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not found" });
  });

  it("routes /api/miauth/* to MiAuth before Mastodon and Misskey", async () => {
    // `check` is POST-only, but the response still comes from the MiAuth
    // sub-app rather than the Mastodon or Fedify catch-alls.
    const response = await get("/api/miauth/session-id/check");
    expect(response.status).toBe(404);
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(body.error.code).toBe("NO_SUCH_ENDPOINT");
  });

  it("routes the rest of /api to the Misskey facade", async () => {
    const response = await get("/api/notes/create");
    expect(response.status).toBe(404);
    const body = (await response.json()) as {
      error: { code: string; id: string };
    };
    expect(body.error.code).toBe("NO_SUCH_ENDPOINT");
    expect(body.error.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("answers /api itself with a Misskey-shaped 404", async () => {
    const response = await get("/api");
    expect(response.status).toBe(404);
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(body.error.code).toBe("NO_SUCH_ENDPOINT");
  });

  it("keeps unknown /api paths away from Fedify", async () => {
    const response = await get("/api/does-not-exist");
    expect(response.status).toBe(404);
    const body = (await response.json()) as {
      error: { code: string };
    };
    expect(body.error.code).toBe("NO_SUCH_ENDPOINT");
  });
});

describe("OAuth routes", () => {
  it("answers /oauth/token without falling through to Fedify", async () => {
    // The token endpoint is POST-only; GET is answered by the OAuth
    // catch-all, not by Fedify.
    const response = await get("/oauth/token");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  });

  it("answers the OAuth discovery document", async () => {
    const response = await get("/.well-known/oauth-authorization-server");
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.authorization_endpoint).toContain("/oauth/authorize");
  });
});

describe("request ids", () => {
  it("tags normal responses", async () => {
    const response = await get("/api");
    expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("shares the id between the Misskey body and the header", async () => {
    const response = await get("/api/does-not-exist");
    const header = response.headers.get("x-request-id");
    const body = (await response.json()) as { error: { id: string } };
    expect(body.error.id).toBe(header);
  });
});
