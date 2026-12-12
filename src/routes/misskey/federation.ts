import { Hono } from "hono";

import { federationInstancesSchema } from "../../api/misskey/schemas.ts";
import { misskeyJson, misskeyQuery } from "../../api/misskey/validator.ts";
import { listKnownInstances } from "../../db/tables/instances.ts";
import type { AppEnv } from "../../types.ts";

/**
 * Federation discovery from the actors we have already seen.
 *
 * Software name/version, icon, and moderation flags are not known yet, so they
 * are null/false. TODO: populate them when remote NodeInfo and instance
 * metadata are fetched and cached.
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
    input.silenced === true ||
    input.notResponding === true ||
    input.subscribing === true ||
    input.publishing === true
  ) {
    return c.json([]);
  }
  const instances = await listKnownInstances(c.env.DB, {
    limit: Math.min(offset + limit, 100),
    sort: input.sort,
    host: input.host,
  });
  const page = instances.slice(offset, offset + limit);

  return c.json(
    page.map((instance) => ({
      id: instance.domain,
      firstRetrievedAt: instance.firstSeen,
      host: instance.domain,
      usersCount: instance.users,
      notesCount: instance.notes,
      followingCount: 0,
      followersCount: 0,
      isNotResponding: false,
      isSuspended: false,
      suspensionState: "none",
      isBlocked: false,
      softwareName: null,
      softwareVersion: null,
      openRegistrations: null,
      name: null,
      description: null,
      maintainerName: null,
      maintainerEmail: null,
      isSilenced: false,
      isMediaSilenced: false,
      iconUrl: null,
      faviconUrl: null,
      themeColor: null,
      infoUpdatedAt: instance.latestSeen,
      latestRequestReceivedAt: instance.latestSeen,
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
