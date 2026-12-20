// SPDX-License-Identifier: AGPL-3.0-or-later

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createActorKeyJwks } from "../../test/helpers/actor-keys.ts";
import {
  createTestPasskey,
  registrationResponse,
} from "../../test/helpers/webauthn.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const stateDir = path.resolve(here, "../.state");

export const MILIGHT = "https://milight.test";
export const MISSKEY = "https://misskey.test";
export const SINK = "https://sink.test";

export type Json = Record<string, any>;

export interface TestUser {
  id: string;
  username: string;
  token: string;
}

export interface FederationPair {
  misskey: TestUser;
  milight: TestUser;
}

function readState(name: string): Json {
  const file = path.join(stateDir, `${name}.json`);
  if (!existsSync(file)) {
    throw new Error(
      `lab state ${file} is missing. Start the lab and run \`bun run lab:bootstrap\` first (see lab/README.md).`,
    );
  }
  return JSON.parse(readFileSync(file, "utf8")) as Json;
}

export function misskeyAdminToken(): string {
  const token = readState("misskey").admin?.token;
  if (typeof token !== "string") {
    throw new Error(
      "lab state has no Misskey admin token; run bun run lab:bootstrap",
    );
  }
  return token;
}

/** Fixed bootstrap account (e.g. alice / bob) created by lab:bootstrap. */
export function bootstrapUser(
  service: "misskey" | "milight",
  username: string,
): TestUser {
  const user = readState(service).users?.[username] as TestUser | undefined;
  if (user?.token == null || user.id == null) {
    throw new Error(
      `lab state has no ${service} user ${username}; run bun run lab:bootstrap`,
    );
  }
  return user;
}

async function call(
  origin: string,
  endpoint: string,
  params: Json,
  token?: string,
): Promise<{ status: number; body: Json | null }> {
  const body: Json = { ...params };
  if (token != null) body.i = token;
  let response: Response;
  try {
    response = await fetch(`${origin}/api/${endpoint}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    throw new Error(
      `request to ${origin}/api/${endpoint} failed: ${String(error)}. ` +
        "Is the lab running? Use `bun run test:lab` so the local CA is trusted.",
    );
  }
  const text = await response.text();
  let parsed: Json | null = null;
  if (text !== "") {
    try {
      parsed = JSON.parse(text) as Json;
    } catch {
      parsed = { raw: text };
    }
  }
  return { status: response.status, body: parsed };
}

async function callOrThrow(
  origin: string,
  endpoint: string,
  params: Json,
  token?: string,
): Promise<Json> {
  const { status, body } = await call(origin, endpoint, params, token);
  if (status < 200 || status >= 300) {
    throw new Error(
      `${origin}/api/${endpoint} failed with HTTP ${status}: ${JSON.stringify(body)}`,
    );
  }
  return body ?? {};
}

export function misskeyApi(
  endpoint: string,
  params: Json = {},
  token?: string,
): Promise<Json> {
  return callOrThrow(MISSKEY, endpoint, params, token);
}

export function milightApi(
  endpoint: string,
  params: Json = {},
  token?: string,
): Promise<Json> {
  return callOrThrow(MILIGHT, endpoint, params, token);
}

/** Raw variant for asserting error envelopes without throwing. */
export function rawApi(
  origin: string,
  endpoint: string,
  params: Json = {},
  token?: string,
): Promise<{ status: number; body: Json | null }> {
  return call(origin, endpoint, params, token);
}

async function createMisskeyUser(
  username: string,
  password: string,
): Promise<TestUser> {
  const created = await misskeyApi(
    "admin/accounts/create",
    { username, password },
    misskeyAdminToken(),
  );
  if (typeof created.token !== "string" || typeof created.id !== "string") {
    throw new Error(
      `unexpected admin/accounts/create response: ${JSON.stringify(created)}`,
    );
  }
  return { id: created.id, username, token: created.token };
}

/**
 * Registers a real milight account through the passkey signup flow using the
 * software authenticator from the Workers test helpers.
 */
export async function signUpMilightUser(
  username: string,
  displayName = username,
): Promise<TestUser> {
  const passkey = await createTestPasskey("milight.test");
  const keys = await createActorKeyJwks();

  const optionsResponse = await fetch(`${MILIGHT}/login/register/options`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, name: displayName }),
  });
  const optionsBody = (await optionsResponse.json()) as Json;
  if (optionsResponse.status !== 200) {
    throw new Error(
      `milight signup options failed: HTTP ${optionsResponse.status} ${JSON.stringify(optionsBody)}`,
    );
  }

  const registration = await registrationResponse(passkey, {
    challenge: optionsBody.options.challenge,
    origin: MILIGHT,
  });
  const verifyResponse = await fetch(`${MILIGHT}/login/register/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: optionsBody.id,
      response: registration,
      name: displayName,
      keys,
    }),
  });
  const verifyBody = (await verifyResponse.json()) as Json;
  if (verifyResponse.status !== 200 || typeof verifyBody.token !== "string") {
    throw new Error(
      `milight signup verify failed: HTTP ${verifyResponse.status} ${JSON.stringify(verifyBody)}`,
    );
  }
  return {
    id: verifyBody.user.id as string,
    username,
    token: verifyBody.token as string,
  };
}

/** Creates a fresh Misskey + milight user pair with unique usernames. */
export async function createFederationPair(): Promise<FederationPair> {
  const suffix = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  const misskeyUsername = `e2em_${suffix}`;
  const milightUsername = `e2el_${suffix}`;
  const [misskey, milight] = await Promise.all([
    createMisskeyUser(misskeyUsername, `lab-password-${suffix}`),
    signUpMilightUser(milightUsername),
  ]);
  return { misskey, milight };
}

/** Resolves a Misskey actor on milight (milight-side actor ID). */
export async function resolveMisskeyUserOnMilight(
  milightViewerToken: string,
  misskeyUsername: string,
): Promise<Json> {
  return await milightApi(
    "users/show",
    { username: misskeyUsername, host: "misskey.test" },
    milightViewerToken,
  );
}

/** Resolves a milight actor on Misskey (Misskey-side user ID + raw object). */
export async function resolveMilightUserOnMisskey(
  misskeyViewerToken: string,
  milightUsername: string,
): Promise<{ id: string; user: Json }> {
  const uri = `${MILIGHT}/users/${milightUsername}`;
  const result = await misskeyApi("ap/show", { uri }, misskeyViewerToken);
  if (result.type !== "User" || typeof result.object?.id !== "string") {
    throw new Error(
      `unexpected ap/show response for ${uri}: ${JSON.stringify(result)}`,
    );
  }
  return { id: result.object.id as string, user: result.object as Json };
}

export interface WaitOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

/** Polls until `check` returns a truthy value. Federation is asynchronous. */
export async function waitFor<T>(
  description: string,
  check: () => Promise<T | null | undefined | false>,
  { timeoutMs = 25_000, intervalMs = 250 }: WaitOptions = {},
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  const detail =
    lastError == null
      ? ""
      : ` (last error: ${lastError instanceof Error ? lastError.message : JSON.stringify(lastError)})`;
  throw new Error(
    `timed out after ${timeoutMs}ms waiting for ${description}${detail}`,
  );
}

export async function misskeyRelation(
  user: TestUser,
  remoteUserId: string,
): Promise<Json> {
  const relations = await misskeyApi(
    "users/relation",
    { userId: remoteUserId },
    user.token,
  );
  return (relations as Json[])[0] ?? {};
}

export async function milightRelation(
  user: TestUser,
  remoteUserId: string,
): Promise<Json> {
  const relations = await milightApi(
    "users/relation",
    { userId: remoteUserId },
    user.token,
  );
  return (relations as Json[])[0] ?? {};
}

export async function waitForMisskeyFollowState(
  user: TestUser,
  remoteUserId: string,
  field: "isFollowing" | "isFollowed",
  expected: boolean,
): Promise<Json> {
  return await waitFor(`Misskey ${field}=${expected}`, async () => {
    const relation = await misskeyRelation(user, remoteUserId);
    return relation[field] === expected ? relation : null;
  });
}

export async function waitForMilightFollowState(
  user: TestUser,
  remoteUserId: string,
  field: "isFollowing" | "isFollowed",
  expected: boolean,
): Promise<Json> {
  return await waitFor(`milight ${field}=${expected}`, async () => {
    const relation = await milightRelation(user, remoteUserId);
    return relation[field] === expected ? relation : null;
  });
}

export async function misskeyTimeline(user: TestUser): Promise<Json[]> {
  return (await misskeyApi(
    "notes/timeline",
    { limit: 30 },
    user.token,
  )) as Json[];
}

export async function milightTimeline(user: TestUser): Promise<Json[]> {
  return (await milightApi(
    "notes/timeline",
    { limit: 30 },
    user.token,
  )) as Json[];
}

export async function waitForMisskeyTimelineText(
  user: TestUser,
  text: string,
): Promise<Json> {
  return await waitFor(`Misskey timeline to contain "${text}"`, async () => {
    const notes = await misskeyTimeline(user);
    return notes.find((note) => note.text === text) ?? null;
  });
}

export async function misskeyNotifications(user: TestUser): Promise<Json[]> {
  return (await misskeyApi(
    "i/notifications",
    { limit: 50, markAsRead: false },
    user.token,
  )) as Json[];
}

export async function milightNotifications(user: TestUser): Promise<Json[]> {
  return (await milightApi(
    "i/notifications",
    { limit: 50, markAsRead: false },
    user.token,
  )) as Json[];
}

export async function waitForMisskeyNotification(
  user: TestUser,
  predicate: (notification: Json) => boolean,
  description: string,
): Promise<Json> {
  return await waitFor(description, async () => {
    const notifications = await misskeyNotifications(user);
    return notifications.find(predicate) ?? null;
  });
}

export async function waitForMilightNotification(
  user: TestUser,
  predicate: (notification: Json) => boolean,
  description: string,
): Promise<Json> {
  return await waitFor(description, async () => {
    const notifications = await milightNotifications(user);
    return notifications.find(predicate) ?? null;
  });
}

export async function waitForMilightTimelineText(
  user: TestUser,
  text: string,
): Promise<Json> {
  return await waitFor(`milight timeline to contain "${text}"`, async () => {
    const notes = await milightTimeline(user);
    return notes.find((note) => note.text === text) ?? null;
  });
}

export async function waitForMisskeyTimelineAbsence(
  user: TestUser,
  text: string,
): Promise<void> {
  await waitFor(`Misskey timeline to drop "${text}"`, async () => {
    const notes = await misskeyTimeline(user);
    return notes.every((note) => note.text !== text);
  });
}

export async function waitForMilightTimelineAbsence(
  user: TestUser,
  text: string,
): Promise<void> {
  await waitFor(`milight timeline to drop "${text}"`, async () => {
    const notes = await milightTimeline(user);
    return notes.every((note) => note.text !== text);
  });
}
