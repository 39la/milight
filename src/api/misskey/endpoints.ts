// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Endpoints } from "misskey-js";

/**
 * Upstream Misskey endpoints served under `/api/`.
 *
 * This literal list is the contract between the Hono route table and the
 * client: the test in `test/routes/misskey-endpoints.test.ts` compares it with
 * the registered routes, and `satisfies` keeps every name valid against the
 * pinned `misskey-js` release. Endpoints outside this list are intentionally
 * not implemented.
 */
export const MISSKEY_ENDPOINTS = [
  "admin/emoji/add",
  "admin/emoji/copy",
  "admin/emoji/delete",
  "admin/emoji/delete-bulk",
  "admin/emoji/update",
  "ap/get",
  "ap/show",
  "charts/user/following",
  "charts/user/notes",
  "drive/files",
  "drive/files/create",
  "drive/files/delete",
  "drive/files/show",
  "emoji",
  "emojis",
  "federation/instances",
  "following/create",
  "following/delete",
  "following/list",
  "hashtags/list",
  "hashtags/search",
  "hashtags/show",
  "hashtags/trend",
  "i",
  "i/claim-achievement",
  "i/favorites",
  "i/notifications",
  "i/notifications-grouped",
  "i/registry/get",
  "i/registry/get-all",
  "i/registry/get-detail",
  "i/registry/keys",
  "i/registry/remove",
  "i/registry/scopes-with-domain",
  "i/registry/set",
  "i/update",
  "meta",
  "notes",
  "notes/children",
  "notes/conversation",
  "notes/create",
  "notes/delete",
  "notes/favorites/create",
  "notes/favorites/delete",
  "notes/featured",
  "notes/global-timeline",
  "notes/hybrid-timeline",
  "notes/local-timeline",
  "notes/mentions",
  "notes/reactions",
  "notes/reactions/create",
  "notes/reactions/delete",
  "notes/renotes",
  "notes/replies",
  "notes/search-by-tag",
  "notes/show",
  "notes/show-partial-bulk",
  "notes/state",
  "notes/timeline",
  "notes/unrenote",
  "notifications/flush",
  "notifications/mark-all-as-read",
  "ping",
  "pinned-users",
  "signin-with-passkey",
  "stats",
  "username/available",
  "users",
  "users/achievements",
  "users/followers",
  "users/following",
  "users/notes",
  "users/reactions",
  "users/relation",
  "users/show",
  "v2/admin/emoji/list",
] as const satisfies readonly (keyof Endpoints)[];

/**
 * Aliases that exist only in FedifaaS. The official client does not call
 * these, but keeping the route surface explicit makes it clear which names are
 * not covered by `Endpoints`.
 */
export const FEDIFAAS_ENDPOINTS = [
  "notifications",
  "notifications/mark-as-read",
] as const;

export const IMPLEMENTED_ENDPOINTS = [
  ...MISSKEY_ENDPOINTS,
  ...FEDIFAAS_ENDPOINTS,
] as const;
