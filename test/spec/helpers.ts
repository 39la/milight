import { env } from "cloudflare:test";

import { app } from "../../src/app.ts";
import type { Env } from "../../src/env.ts";
import { insertPost } from "../../src/db/tables/posts.ts";
import type { ActorRecord } from "../../src/db/tables/actors.ts";
import type { UserRecord } from "../../src/db/tables/users.ts";
import {
  TEST_ORIGIN,
  seedAccessToken,
  seedLocalActor,
  seedUser,
} from "../helpers/db.ts";
import { ulid } from "ulid";

export interface SignedIn {
  user: UserRecord;
  actor: ActorRecord;
  token: string;
}

/** Creates a local account, actor, and MiAuth token for spec tests. */
export async function signedIn(username: string): Promise<SignedIn> {
  const user = await seedUser(env.DB, { username });
  const actor = await seedLocalActor(env.DB, user);
  const token = await seedAccessToken(env.DB, user.id);
  return { user, actor, token };
}

/** Calls a Misskey endpoint with the token in the body's `i` field. */
export async function call(
  endpoint: string,
  body: Record<string, unknown> = {},
  token?: string,
): Promise<Response> {
  const payload = token == null ? body : { i: token, ...body };
  return await app.request(
    `${TEST_ORIGIN}/api/${endpoint}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
    env as Env,
  );
}

/** Returns the Misskey error code, or null for a successful response. */
export async function errorCode(response: Response): Promise<string | null> {
  if (response.ok) return null;
  const body = (await response.json()) as {
    error?: { code?: unknown };
  };
  return typeof body.error?.code === "string" ? body.error.code : null;
}

/** Seeds one public local post by an existing actor. */
export async function seedPost(
  actorId: string,
  content = "spec",
): Promise<string> {
  const id = ulid();
  const uri = `${TEST_ORIGIN}/users/spec/statuses/${id}`;
  const now = new Date().toISOString();
  await insertPost(env.DB, {
    id,
    actor_id: actorId,
    uri,
    url: uri,
    type: "Note",
    content_html: `<p>${content}</p>`,
    content_source: content,
    summary: null,
    sensitive: 0,
    visibility: "public",
    language: null,
    published_at: now,
    in_reply_to_uri: null,
    raw_json: null,
    is_local: 1,
    created_at: now,
    updated_at: now,
  });
  return id;
}
