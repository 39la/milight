// SPDX-License-Identifier: AGPL-3.0-or-later

import * as assert from "node:assert";
import { env } from "cloudflare:test";

import { app } from "../../src/app.ts";
import type { Env } from "../../src/env.ts";
import {
  seedAccessToken,
  seedLocalActor,
  seedUser,
  TEST_ORIGIN,
} from "../helpers/db.ts";

/**
 * Adapter for running Misskey's backend e2e tests against this Worker.
 *
 * The upstream test file stays in its own checkout and is never copied here;
 * `vitest.config.ts` resolves its `../utils.js` import to this module.
 */

export interface UserToken {
  token: string;
  bearer?: boolean;
}

export const UserToken = Symbol("UserToken");

export interface ApiResult {
  status: number;
  headers: Headers;
  body: any;
}

export async function api(
  path: string,
  params: Record<string, unknown>,
  me?: UserToken,
): Promise<ApiResult> {
  const headers = new Headers({ "content-type": "application/json" });
  const body: Record<string, unknown> = { ...params };
  if (me?.bearer) headers.set("authorization", `Bearer ${me.token}`);
  else if (me) body.i = me.token;

  const response = await app.request(
    `${TEST_ORIGIN}/api/${path}`,
    { method: "POST", headers, body: JSON.stringify(body) },
    env as Env,
  );
  const type = response.headers.get("content-type") ?? "";
  const parsed = type.includes("application/json")
    ? await response.json()
    : null;
  return { status: response.status, headers: response.headers, body: parsed };
}

export async function relativeFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  return await app.request(
    new URL(path, TEST_ORIGIN).toString(),
    init,
    env as Env,
  );
}

export async function signup(
  params: Record<string, unknown> = {},
): Promise<any> {
  const username = String(params.username);
  const user = await seedUser(env.DB, { username });
  await seedLocalActor(env.DB, user);
  const token = await seedAccessToken(env.DB, user.id);
  return { id: user.id, username, token };
}

export async function post(
  user: UserToken,
  params: Record<string, unknown>,
): Promise<any> {
  const response = await api("notes/create", params, user);
  assert.strictEqual(
    response.status,
    200,
    `notes/create failed: ${JSON.stringify(response.body)}`,
  );
  return response.body.createdNote;
}

export async function successfulApiCall(
  request: {
    endpoint: string;
    parameters: Record<string, unknown>;
    user?: UserToken;
  },
  assertion: { status?: number } = {},
): Promise<any> {
  const response = await api(
    request.endpoint,
    request.parameters,
    request.user,
  );
  const status = assertion.status ?? (response.body == null ? 204 : 200);
  assert.strictEqual(response.status, status, JSON.stringify(response.body));
  return response.body;
}

export async function failedApiCall(
  request: {
    endpoint: string;
    parameters: Record<string, unknown>;
    user?: UserToken;
  },
  assertion: { status: number; code: string; id: string },
): Promise<void> {
  const response = await api(
    request.endpoint,
    request.parameters,
    request.user,
  );
  assert.strictEqual(
    response.status,
    assertion.status,
    JSON.stringify(response.body),
  );
  assert.strictEqual(response.body?.error?.code, assertion.code);
  assert.strictEqual(response.body?.error?.id, assertion.id);
}

export function castAsError(body: any): any {
  return body;
}
