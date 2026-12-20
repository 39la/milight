// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Bootstraps the local verification lab: the upstream Misskey accounts and
// the milight accounts, with their API tokens written to lab/.state/.
//
// Run with the lab containers and `cf dev` (INSTANCE_ORIGIN=https://milight.test)
// already up:
//
//   NODE_EXTRA_CA_CERTS=lab/.state/certs/rootCA.crt bun lab/scripts/bootstrap.ts
//
// This script only talks to public HTTP APIs. milight accounts go through the
// real passkey registration flow with a software authenticator.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createActorKeyJwks } from "../../test/helpers/actor-keys.ts";
import {
  createTestPasskey,
  registrationResponse,
} from "../../test/helpers/webauthn.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const stateDir = path.resolve(here, "../.state");
const MILIGHT = "https://milight.test";
const MISSKEY = "https://misskey.test";

const USERS = ["alice", "bob"] as const;
const MISSKEY_ADMIN = { username: "admin", password: "admin" };
const passwordFor = (username: string) => `${username}-lab-password`;

type Json = Record<string, any>;

function statePath(name: string): string {
  return path.join(stateDir, `${name}.json`);
}

function readState(name: string): Json {
  const file = statePath(name);
  if (!existsSync(file)) return {};
  return JSON.parse(readFileSync(file, "utf8")) as Json;
}

function writeState(name: string, state: Json): void {
  writeFileSync(statePath(name), `${JSON.stringify(state, null, 2)}\n`);
}

async function call(
  origin: string,
  endpoint: string,
  params: Json,
  token?: string,
): Promise<{ status: number; body: Json }> {
  const body: Json = { ...params };
  if (token != null) body.i = token;
  const response = await fetch(`${origin}/api/${endpoint}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: Json = {};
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
  return body;
}

async function waitFor(origin: string, label: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/api/meta`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (response.ok) return;
      lastError = new Error(`HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `${label} is not reachable at ${origin} (${String(lastError)}). ` +
      "Is the lab running? See lab/README.md.",
  );
}

const MISSING_USER_ERROR_ID = "6cc579cc-885d-43d8-95c2-b8c7fc963280";

/** Misskey rate-limits sign-in attempts per client IP; keep them spaced out. */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function misskeySignin(
  username: string,
  password: string,
): Promise<Json | null> {
  await sleep(1100);
  const { status, body } = await call(MISSKEY, "signin-flow", {
    username,
    password,
  });
  if (status === 200 && typeof body.i === "string") return body;
  if (body?.error?.id === MISSING_USER_ERROR_ID) return null;
  throw new Error(
    `misskey signin-flow(${username}) failed: HTTP ${status} ${JSON.stringify(body)}`,
  );
}

async function ensureMisskeyAdmin(previous: Json | undefined): Promise<Json> {
  let session = await misskeySignin(
    MISSKEY_ADMIN.username,
    MISSKEY_ADMIN.password,
  );
  if (session == null && previous?.token != null) {
    // The stored token may still be valid even if we cannot sign in again yet.
    const { status, body } = await call(MISSKEY, "i", {}, previous.token);
    if (status === 200) session = { id: body.id, i: previous.token };
  }
  if (session == null) {
    // The upstream API allows creating the first account without a token.
    await callOrThrow(MISSKEY, "admin/accounts/create", MISSKEY_ADMIN);
    session = await misskeySignin(
      MISSKEY_ADMIN.username,
      MISSKEY_ADMIN.password,
    );
    if (session == null)
      throw new Error("admin creation succeeded but sign-in failed");
  }
  const token = session.i as string;
  const admin = { ...MISSKEY_ADMIN, id: session.id as string, token };

  await callOrThrow(
    MISSKEY,
    "admin/update-meta",
    {
      name: "Misskey Lab",
      description: "Local upstream Misskey for milight verification",
      federation: "all",
      disableRegistration: true,
    },
    token,
  );
  // Keep automated sign-ins from tripping the upstream rate limiter.
  await callOrThrow(
    MISSKEY,
    "admin/roles/update-default-policies",
    { policies: { rateLimitFactor: 0 } },
    token,
  );
  return admin;
}

async function ensureMisskeyUsers(admin: Json): Promise<Record<string, Json>> {
  const users: Record<string, Json> = {};
  for (const username of USERS) {
    const password = passwordFor(username);
    let session = await misskeySignin(username, password);
    if (session == null) {
      await callOrThrow(
        MISSKEY,
        "admin/accounts/create",
        { username, password },
        admin.token,
      );
      session = await misskeySignin(username, password);
      if (session == null)
        throw new Error(`created ${username} but sign-in failed`);
    }
    users[username] = {
      username,
      password,
      id: session.id as string,
      token: session.i as string,
    };
  }
  return users;
}

async function ensureMilightUser(
  existing: Json | undefined,
  username: string,
): Promise<Json> {
  if (existing?.token != null) {
    const { status, body } = await call(MILIGHT, "i", {}, existing.token);
    if (status === 200 && body.id === existing.id) {
      return existing;
    }
  }

  const passkey = await createTestPasskey("milight.test");
  const keys = await createActorKeyJwks();
  const optionsResponse = await fetch(`${MILIGHT}/login/register/options`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, name: username }),
  });
  const optionsBody = (await optionsResponse.json()) as Json;
  if (optionsResponse.status !== 200) {
    throw new Error(
      `milight signup options for ${username} failed: HTTP ${optionsResponse.status} ` +
        `${JSON.stringify(optionsBody)}. ` +
        "If the account already exists but lab/.state is missing, reset the lab (lab/scripts/reset.sh).",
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
      name: username,
      keys,
    }),
  });
  const verifyBody = (await verifyResponse.json()) as Json;
  if (verifyResponse.status !== 200 || typeof verifyBody.token !== "string") {
    throw new Error(
      `milight signup verify for ${username} failed: HTTP ${verifyResponse.status} ` +
        JSON.stringify(verifyBody),
    );
  }
  return {
    username,
    id: verifyBody.user.id as string,
    token: verifyBody.token as string,
  };
}

async function main(): Promise<void> {
  mkdirSync(stateDir, { recursive: true });
  await waitFor(MILIGHT, "milight (cf dev)");
  await waitFor(MISSKEY, "upstream Misskey");

  const misskeyState = readState("misskey");
  misskeyState.origin = MISSKEY;
  let admin: Json | undefined = misskeyState.admin;
  if (admin?.token != null) {
    const { status, body } = await call(MISSKEY, "i", {}, admin.token);
    if (status !== 200 || body.isAdmin !== true) admin = undefined;
  }
  misskeyState.admin = admin ?? (await ensureMisskeyAdmin(misskeyState.admin));
  misskeyState.users = {
    ...misskeyState.users,
    ...(await ensureMisskeyUsers(misskeyState.admin)),
  };
  writeState("misskey", misskeyState);

  const milightState = readState("milight");
  milightState.origin = MILIGHT;
  milightState.users = milightState.users ?? {};
  for (const username of USERS) {
    milightState.users[username] = await ensureMilightUser(
      milightState.users[username],
      username,
    );
  }
  writeState("milight", milightState);

  console.log("upstream Misskey:");
  console.log(
    `  admin  id=${misskeyState.admin.id} token=${misskeyState.admin.token.slice(0, 8)}…`,
  );
  for (const username of USERS) {
    const user = misskeyState.users[username];
    console.log(
      `  ${username.padEnd(6)} id=${user.id} token=${user.token.slice(0, 8)}…`,
    );
  }
  console.log("milight:");
  for (const username of USERS) {
    const user = milightState.users[username];
    console.log(
      `  ${username.padEnd(6)} id=${user.id} token=${user.token.slice(0, 8)}…`,
    );
  }
  console.log(`state: ${stateDir}`);
}

await main();
