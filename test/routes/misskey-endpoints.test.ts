// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vite-plus/test";

import {
  FEDIFAAS_ENDPOINTS,
  IMPLEMENTED_ENDPOINTS,
  MISSKEY_ENDPOINTS,
} from "../../src/api/misskey/endpoints.ts";
import { emojiAdminV2Routes } from "../../src/routes/misskey/emojis.ts";
import { misskeyRoutes } from "../../src/routes/misskey/index.ts";

/** Hono registers middleware and handlers as separate entries; compare names. */
function routedEndpoints(): string[] {
  const keys = new Set<string>();
  for (const route of misskeyRoutes.routes) {
    if (route.method !== "POST" && route.method !== "GET") continue;
    keys.add(route.path.replace(/^\/+/, ""));
  }
  for (const route of emojiAdminV2Routes.routes) {
    if (route.method !== "POST" && route.method !== "GET") continue;
    keys.add(`v2/admin/emoji/${route.path.replace(/^\/+/, "")}`);
  }
  return [...keys].sort();
}

describe("Misskey endpoint surface", () => {
  it("matches the routes registered under /api", () => {
    expect(routedEndpoints()).toEqual([...IMPLEMENTED_ENDPOINTS].sort());
  });

  it("keeps FedifaaS-only aliases disjoint from upstream names", () => {
    const upstream = new Set<string>(MISSKEY_ENDPOINTS);
    expect(FEDIFAAS_ENDPOINTS.filter((name) => upstream.has(name))).toEqual([]);
  });
});
