// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vite-plus/test";

import { MISSKEY_ENDPOINTS } from "../../src/api/misskey/endpoints.ts";
import { emojiAdminV2Routes } from "../../src/routes/misskey/emojis.ts";
import { misskeyRoutes } from "../../src/routes/misskey/index.ts";

/** Hono registers middleware and handlers as separate entries; compare names. */
function routedEndpoints(): string[] {
  const keys = new Set<string>();
  for (const route of misskeyRoutes.routes) {
    if (route.method !== "POST" && route.method !== "GET") continue;
    const path = route.path.replace(/^\/+/, "");
    if (path !== "*") keys.add(path);
  }
  for (const route of emojiAdminV2Routes.routes) {
    if (route.method !== "POST" && route.method !== "GET") continue;
    keys.add(`v2/admin/emoji/${route.path.replace(/^\/+/, "")}`);
  }
  return [...keys].sort();
}

describe("Misskey endpoint surface", () => {
  it("matches the routes registered under /api", () => {
    expect(routedEndpoints()).toEqual([...MISSKEY_ENDPOINTS].sort());
  });
});
