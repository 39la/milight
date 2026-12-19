// SPDX-License-Identifier: AGPL-3.0-or-later

import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { app } from "../../src/app.ts";
import { insertFile } from "../../src/db/tables/files.ts";
import {
  resetDb,
  seedAccessToken,
  seedLocalActor,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";

const PNG_1X1 = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

const SVG_XSS = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
);

async function upload(
  token: string,
  name: string,
  type: string,
  bytes: Uint8Array,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type }));
  const response = await app.request(
    `${TEST_ORIGIN}/api/drive/files/create`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: form,
    },
    env,
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text === "" ? null : (JSON.parse(text) as Record<string, unknown>),
  };
}

describe("drive media validation and delivery", () => {
  let userId: string;
  let token: string;

  beforeEach(async () => {
    await resetDb(env.DB);
    const user = await seedUser(env.DB, { username: "media_user" });
    await seedLocalActor(env.DB, user);
    userId = user.id;
    token = await seedAccessToken(env.DB, user.id, "read write");
  });

  it("rejects SVG uploads regardless of the file name or declared type", async () => {
    const svg = await upload(token, "evil.svg", "image/svg+xml", SVG_XSS);
    expect(svg.status).toBe(400);

    const disguised = await upload(token, "evil.png", "image/png", SVG_XSS);
    expect(disguised.status).toBe(400);

    const row = await env.DB.prepare(
      "select count(*) as total from files where user_id = ?",
    )
      .bind(userId)
      .first<{ total: number }>();
    expect(row?.total).toBe(0);
  });

  it("accepts a real raster image and serves it with sandboxing headers", async () => {
    const uploaded = await upload(token, "spoofed.svg", "text/plain", PNG_1X1);
    expect(uploaded.status).toBe(200);
    expect(uploaded.body?.type).toBe("image/png");
    const id = String(uploaded.body?.id);

    const served = await app.request(`${TEST_ORIGIN}/files/${id}`, {}, env);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/png");
    expect(served.headers.get("content-disposition")).toBe("inline");
    expect(served.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    expect(served.headers.get("content-security-policy")).toContain("sandbox");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("serves pre-existing SVG files as a sandboxed attachment", async () => {
    const id = "legacy-svg";
    const key = `files/${id}/legacy.svg`;
    await env.MEDIA.put(key, SVG_XSS, {
      httpMetadata: { contentType: "image/svg+xml" },
    });
    await insertFile(env.DB, {
      id,
      userId,
      name: "legacy.svg",
      type: "image/svg+xml",
      size: SVG_XSS.byteLength,
      key,
      url: `${TEST_ORIGIN}/files/${id}`,
      isSensitive: false,
      caption: null,
      width: null,
      height: null,
      createdAt: new Date().toISOString(),
    });

    const served = await app.request(`${TEST_ORIGIN}/files/${id}`, {}, env);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/octet-stream");
    expect(served.headers.get("content-disposition")).toBe("attachment");
    expect(served.headers.get("content-security-policy")).toContain(
      "default-src 'none'",
    );
    expect(served.headers.get("content-security-policy")).toContain("sandbox");
  });

  it("no longer advertises SVG as an uploadable type", async () => {
    const response = await app.request(
      `${TEST_ORIGIN}/api/meta`,
      { method: "POST", headers: { "content-type": "application/json" } },
      env,
    );
    const body = (await response.json()) as {
      policies: { uploadableFileTypes: string[] };
    };
    expect(body.policies.uploadableFileTypes).not.toContain("image/svg+xml");
    expect(body.policies.uploadableFileTypes).toContain("image/png");
  });
});
