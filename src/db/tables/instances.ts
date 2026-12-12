import {
  and,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  max,
  min,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import { batch, orm } from "../client.ts";
import { actors, follows, instances, posts } from "../schema.ts";

/**
 * Known remote instances derived from actors we have already seen.
 *
 * There is no separate instance table yet: the actors table is the source of
 * truth for federation. Counts are best-effort and only include public posts
 * that still exist.
 */

export type InstanceMetadata = typeof instances.$inferSelect;

export async function listInstanceMetadata(
  db: D1Database,
  domains: string[],
): Promise<Map<string, InstanceMetadata>> {
  if (domains.length === 0) return new Map();
  const rows = await orm(db)
    .select()
    .from(instances)
    .where(inArray(instances.domain, domains));
  return new Map(rows.map((row) => [row.domain, row]));
}

export async function upsertInstanceMetadata(
  db: D1Database,
  input: typeof instances.$inferInsert,
): Promise<void> {
  await orm(db)
    .insert(instances)
    .values(input)
    .onConflictDoUpdate({
      target: instances.domain,
      set: {
        software_name: input.software_name ?? null,
        software_version: input.software_version ?? null,
        name: input.name ?? null,
        description: input.description ?? null,
        open_registrations: input.open_registrations ?? null,
        users_count: input.users_count ?? null,
        notes_count: input.notes_count ?? null,
        icon_url: input.icon_url ?? null,
        favicon_url: input.favicon_url ?? null,
        theme_color: input.theme_color ?? null,
        maintainer_name: input.maintainer_name ?? null,
        maintainer_email: input.maintainer_email ?? null,
        is_not_responding: input.is_not_responding ?? 0,
        info_updated_at: input.info_updated_at,
        latest_request_received_at: input.latest_request_received_at ?? null,
      },
    });
}

export async function markInstanceFailure(
  db: D1Database,
  domain: string,
  now: string,
  latestRequestReceivedAt: string | null,
): Promise<void> {
  await orm(db)
    .insert(instances)
    .values({
      domain,
      is_not_responding: 1,
      info_updated_at: now,
      latest_request_received_at: latestRequestReceivedAt,
    })
    .onConflictDoUpdate({
      target: instances.domain,
      set: {
        is_not_responding: 1,
        info_updated_at: now,
        latest_request_received_at: latestRequestReceivedAt,
      },
    });
}

export interface KnownInstance {
  domain: string;
  users: number;
  notes: number;
  following: number;
  followers: number;
  isNotResponding: boolean;
  firstSeen: string;
  latestSeen: string;
}

export type InstanceSort =
  | "+latestRequestReceivedAt"
  | "-latestRequestReceivedAt"
  | "+users"
  | "-users"
  | "+notes"
  | "-notes"
  | "+following"
  | "-following"
  | "+followers"
  | "-followers";

export async function listKnownInstances(
  db: D1Database,
  options: {
    limit: number;
    sort?: string | null;
    host?: string;
    federating?: boolean;
    subscribing?: boolean;
    publishing?: boolean;
    notResponding?: boolean;
  },
): Promise<KnownInstance[]> {
  const follower = alias(actors, "follower");
  const followee = alias(actors, "followee");
  const [actorRows, postRows, followingRows, followerRows] = await batch(db, [
    orm(db)
      .select({
        domain: actors.domain,
        users: count(),
        firstSeen: min(actors.created_at),
        latestSeen: max(actors.updated_at),
        isNotResponding: max(instances.is_not_responding),
      })
      .from(actors)
      .leftJoin(instances, eq(instances.domain, actors.domain))
      .where(isNotNull(actors.domain))
      .groupBy(actors.domain),
    orm(db)
      .select({ domain: actors.domain, notes: count() })
      .from(posts)
      .innerJoin(actors, eq(posts.actor_id, actors.id))
      .where(and(isNotNull(actors.domain), eq(posts.visibility, "public")))
      .groupBy(actors.domain),
    orm(db)
      .select({ domain: followee.domain, total: count() })
      .from(follows)
      .innerJoin(follower, eq(follower.id, follows.follower_id))
      .innerJoin(followee, eq(followee.id, follows.followee_id))
      .where(
        and(
          eq(follows.state, "accepted"),
          isNull(follower.domain),
          isNotNull(followee.domain),
        ),
      )
      .groupBy(followee.domain),
    orm(db)
      .select({ domain: follower.domain, total: count() })
      .from(follows)
      .innerJoin(follower, eq(follower.id, follows.follower_id))
      .innerJoin(followee, eq(followee.id, follows.followee_id))
      .where(
        and(
          eq(follows.state, "accepted"),
          isNotNull(follower.domain),
          isNull(followee.domain),
        ),
      )
      .groupBy(follower.domain),
  ]);

  const notesByDomain = new Map(
    postRows.flatMap((row) =>
      row.domain == null ? [] : [[row.domain, row.notes] as const],
    ),
  );
  const followingByDomain = new Map(
    followingRows.flatMap((row) =>
      row.domain == null ? [] : [[row.domain, row.total] as const],
    ),
  );
  const followersByDomain = new Map(
    followerRows.flatMap((row) =>
      row.domain == null ? [] : [[row.domain, row.total] as const],
    ),
  );

  const knownInstances: KnownInstance[] = actorRows.flatMap((row) => {
    if (row.domain == null) return [];
    return [
      {
        domain: row.domain,
        users: row.users,
        notes: notesByDomain.get(row.domain) ?? 0,
        following: followingByDomain.get(row.domain) ?? 0,
        followers: followersByDomain.get(row.domain) ?? 0,
        isNotResponding: (row.isNotResponding ?? 0) === 1,
        firstSeen: row.firstSeen ?? row.latestSeen ?? "",
        latestSeen: row.latestSeen ?? "",
      },
    ];
  });

  const sort = normalizeSort(options.sort);
  const filtered = knownInstances.filter((instance) => {
    if (
      options.host != null &&
      instance.domain !== options.host.toLowerCase()
    ) {
      return false;
    }
    if (options.notResponding !== undefined) {
      if (instance.isNotResponding !== options.notResponding) return false;
    }
    if (options.federating !== undefined) {
      const federating = instance.following > 0 || instance.followers > 0;
      if (federating !== options.federating) return false;
    }
    if (options.subscribing !== undefined) {
      if (instance.followers > 0 !== options.subscribing) return false;
    }
    if (options.publishing !== undefined) {
      if (instance.following > 0 !== options.publishing) return false;
    }
    return true;
  });
  filtered.sort((a, b) => compare(sort, a, b));
  return filtered.slice(0, options.limit);
}

function normalizeSort(sort: string | null | undefined): InstanceSort {
  switch (sort) {
    case "+users":
    case "-users":
    case "+notes":
    case "-notes":
    case "+following":
    case "-following":
    case "+followers":
    case "-followers":
    case "+latestRequestReceivedAt":
    case "-latestRequestReceivedAt":
      return sort;
    // The client uses this for the federation status bar; without request
    // telemetry the last actor activity is the closest equivalent.
    case "+pubSub":
      return "+following";
    case "-pubSub":
      return "-following";
    case "+lastCommunicatedAt":
      return "+latestRequestReceivedAt";
    case "-lastCommunicatedAt":
      return "-latestRequestReceivedAt";
    default:
      return "-latestRequestReceivedAt";
  }
}

function compare(
  sort: InstanceSort,
  a: KnownInstance,
  b: KnownInstance,
): number {
  switch (sort) {
    case "+users":
      return a.users - b.users || a.domain.localeCompare(b.domain);
    case "-users":
      return b.users - a.users || a.domain.localeCompare(b.domain);
    case "+notes":
      return a.notes - b.notes || a.domain.localeCompare(b.domain);
    case "-notes":
      return b.notes - a.notes || a.domain.localeCompare(b.domain);
    case "+following":
      return b.following - a.following || a.domain.localeCompare(b.domain);
    case "-following":
      return a.following - b.following || a.domain.localeCompare(b.domain);
    case "+followers":
      return b.followers - a.followers || a.domain.localeCompare(b.domain);
    case "-followers":
      return a.followers - b.followers || a.domain.localeCompare(b.domain);
    case "+latestRequestReceivedAt":
      return a.latestSeen.localeCompare(b.latestSeen);
    case "-latestRequestReceivedAt":
      return b.latestSeen.localeCompare(a.latestSeen);
  }
}
