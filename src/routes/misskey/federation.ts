import { Hono } from "hono";

import { misskeyError } from "../../api/misskey/errors.ts";
import { readParams } from "../../api/misskey/params.ts";
import {
  federationInstancesSchema,
  federationUpdateRemoteUserSchema,
} from "../../api/misskey/schemas.ts";
import { misskeyJson, misskeyQuery } from "../../api/misskey/validator.ts";
import { findActorById } from "../../db/tables/actors.ts";
import {
  listInstanceMetadata,
  listKnownInstances,
} from "../../db/tables/instances.ts";
import {
  applyInstanceMetadata,
  refreshStaleInstances,
} from "../../ap/instance-info.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import type { AppEnv } from "../../types.ts";
import { requireAuth } from "./shared.ts";

/**
 * Federation discovery from the actors we have already seen, enriched with
 * cached NodeInfo/instance metadata.
 *
 * TODO: moderation state is not modelled yet, so isSuspended/isSilenced/
 * isBlocked/isMediaSilenced stay false and the matching filters return [].
 */
export const federationRoutes = new Hono<AppEnv>();

async function federationInstances(
  c: import("hono").Context<AppEnv>,
  input: import("valibot").InferOutput<typeof federationInstancesSchema>,
) {
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 100);
  const offset = Math.max(input.offset ?? 0, 0);
  // Moderation flags are not modelled; a filter for a non-default state has
  // no rows to return.
  if (
    input.blocked === true ||
    input.suspended === true ||
    input.silenced === true
  ) {
    return c.json([]);
  }
  const instances = await listKnownInstances(c.env.DB, {
    limit: Math.min(offset + limit, 100),
    sort: input.sort,
    host: input.host,
    federating: input.federating,
    subscribing: input.subscribing,
    publishing: input.publishing,
    notResponding: input.notResponding,
  });
  const page = instances.slice(offset, offset + limit);
  const metadata = await listInstanceMetadata(
    c.env.DB,
    page.map((instance) => instance.domain),
  );

  // Refresh missing/stale NodeInfo in the background so the endpoint stays
  // fast even when a remote instance is slow.
  try {
    c.executionCtx.waitUntil(
      refreshStaleInstances(
        c.env,
        page.map((instance) => ({
          domain: instance.domain,
          latestRequestReceivedAt: instance.latestSeen,
        })),
      ),
    );
  } catch {
    // Node/test runtimes may not expose a waitUntil context.
  }

  return c.json(
    page.map((instance) => ({
      id: instance.domain,
      firstRetrievedAt: instance.firstSeen,
      host: instance.domain,
      followingCount: instance.following,
      followersCount: instance.followers,
      isNotResponding: instance.isNotResponding,
      isSuspended: false,
      suspensionState: "none",
      isBlocked: false,
      isSilenced: false,
      isMediaSilenced: false,
      latestRequestReceivedAt: instance.latestSeen,
      ...applyInstanceMetadata(instance, metadata.get(instance.domain) ?? null),
    })),
  );
}

federationRoutes.post(
  "/federation/instances",
  misskeyJson(federationInstancesSchema),
  (c) => federationInstances(c, c.req.valid("json")),
);
federationRoutes.get(
  "/federation/instances",
  misskeyQuery(federationInstancesSchema),
  (c) => federationInstances(c, c.req.valid("query")),
);

/**
 * Refreshes a known remote actor's profile from its Actor document.
 * Mirrors `POST /api/federation/update-remote-user` (requires a credential).
 */
federationRoutes.post(
  "/federation/update-remote-user",
  misskeyJson(federationUpdateRemoteUserSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const { userId } = c.req.valid("json");
    const actor = await findActorById(c.env.DB, userId);
    if (actor == null) {
      return misskeyError(c, "NO_SUCH_USER", "No such user.", 404);
    }
    if (actor.domain == null || actor.uri == null) {
      return misskeyError(
        c,
        "INVALID_PARAM",
        "Specified user is not a remote user.",
        400,
      );
    }
    const origin = resolveOrigin(c.env, c.req.raw);
    try {
      // Load @fedify/vocab lazily; loading it at route-module scope breaks
      // the Cloudflare Vitest worker pool.
      const { refreshRemoteActor } = await import("../../ap/resolve.ts");
      const resolved = await refreshRemoteActor(c.env, origin, actor.uri);
      if (resolved?.type !== "actor") {
        return misskeyError(
          c,
          "INTERNAL_ERROR",
          "Failed to refresh remote user.",
          500,
        );
      }
    } catch (error) {
      console.error("failed to refresh remote user", {
        userId: actor.id,
        uri: actor.uri,
        error,
      });
      return misskeyError(
        c,
        "INTERNAL_ERROR",
        "Failed to refresh remote user.",
        500,
      );
    }
    return c.body(null, 204);
  },
);
