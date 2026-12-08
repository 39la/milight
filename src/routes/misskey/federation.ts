import { Hono } from "hono";

import { validate } from "../../api/validation.ts";
import { federationInstancesSchema } from "../../api/misskey/schemas.ts";
import { listKnownInstances } from "../../db/instances.ts";
import { readParams } from "../../api/misskey/params.ts";
import type { AppEnv } from "../../types.ts";

/**
 * Federation discovery from the actors we have already seen.
 *
 * Software name/version, icon, and moderation flags are not known yet, so they
 * are null/false. TODO: populate them when remote NodeInfo and instance
 * metadata are fetched and cached.
 */
export const federationRoutes = new Hono<AppEnv>();

async function federationInstances(c: import("hono").Context<AppEnv>) {
  const params = await readParams(c);
  const parsed = validate(federationInstancesSchema, params);
  const limit = Math.min(
    Math.max(parsed.ok ? (parsed.value.limit ?? 20) : 20, 1),
    100,
  );
  const instances = await listKnownInstances(c.env.DB, {
    limit,
    sort: parsed.ok ? parsed.value.sort : undefined,
  });

  return c.json(
    instances.map((instance) => ({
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

federationRoutes.post("/federation/instances", federationInstances);
federationRoutes.get("/federation/instances", federationInstances);
