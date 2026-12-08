import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import {
  findRegistryItem,
  listRegistryItems,
  listRegistryScopes,
  removeRegistryItem,
  setRegistryItem,
} from "../../db/registry.ts";
import type { AppEnv } from "../../types.ts";
import { requireAuth, requireWriteScope } from "./shared.ts";
import { readParams } from "../../api/misskey/params.ts";
import {
  registryQuerySchema,
  registrySetSchema,
} from "../../api/misskey/schemas.ts";
import { validate } from "../../api/validation.ts";

/**
 * Misskey's account registry (`i/registry/*`).
 *
 * The official client stores account-scoped settings, plugin state, and cloud
 * preferences here. Every endpoint requires a token; writes also require the
 * `write` scope. Scope arrays are treated as opaque composite keys.
 */

export const registryRoutes = new Hono<AppEnv>();

function parseQuery(params: Record<string, unknown>) {
  const parsed = validate(registryQuerySchema, params);
  return parsed.ok ? parsed.value : { scope: [], key: undefined };
}

registryRoutes.post("/i/registry/get-all", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;

  const { scope } = parseQuery(params);
  const items = await listRegistryItems(c.env.DB, session.user.id, scope);
  const out: Record<string, unknown> = {};
  for (const item of items) out[item.key] = item.value;
  return c.json(out);
});

registryRoutes.post("/i/registry/scopes-with-domain", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;

  const scopes = await listRegistryScopes(c.env.DB, session.user.id);
  return c.json(scopes.map((scope) => ({ scope, domain: null })));
});

registryRoutes.post("/i/registry/keys", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;

  const { scope } = parseQuery(params);
  const items = await listRegistryItems(c.env.DB, session.user.id, scope);
  return c.json(items.map((item) => item.key));
});

registryRoutes.post("/i/registry/get", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;

  const { key, scope } = parseQuery(params);
  if (key == null) return misskeyError(c, "INVALID_PARAM", "key is required.");

  const item = await findRegistryItem(c.env.DB, session.user.id, scope, key);
  if (item == null) return misskeyError(c, "NO_SUCH_KEY", "No such key.", 404);
  return c.json(item.value);
});

registryRoutes.post("/i/registry/get-detail", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;

  const { key, scope } = parseQuery(params);
  if (key == null) return misskeyError(c, "INVALID_PARAM", "key is required.");

  const item = await findRegistryItem(c.env.DB, session.user.id, scope, key);
  if (item == null) return misskeyError(c, "NO_SUCH_KEY", "No such key.", 404);
  return c.json({ updatedAt: item.updated_at, value: item.value });
});

registryRoutes.post("/i/registry/set", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;

  const parsed = validate(registrySetSchema, params);
  if (!parsed.ok) return misskeyError(c, "INVALID_PARAM", parsed.message);
  if (!("value" in params)) {
    return misskeyError(c, "INVALID_PARAM", "value is required.");
  }

  await setRegistryItem(
    c.env.DB,
    session.user.id,
    parsed.value.scope,
    parsed.value.key,
    parsed.value.value,
  );
  return c.body(null, 204);
});

registryRoutes.post("/i/registry/remove", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;

  const { key, scope } = parseQuery(params);
  if (key == null) return misskeyError(c, "INVALID_PARAM", "key is required.");

  await removeRegistryItem(c.env.DB, session.user.id, scope, key);
  return c.body(null, 204);
});
