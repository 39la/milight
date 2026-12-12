import { and, count, eq, isNotNull, max, min } from "drizzle-orm";

import { batch, orm } from "../client.ts";
import { actors, posts } from "../schema.ts";

/**
 * Known remote instances derived from actors we have already seen.
 *
 * There is no separate instance table yet: the actors table is the source of
 * truth for federation. Counts are best-effort and only include public posts
 * that still exist.
 */

export interface KnownInstance {
  domain: string;
  users: number;
  notes: number;
  firstSeen: string;
  latestSeen: string;
}

export type InstanceSort =
  | "+latestRequestReceivedAt"
  | "-latestRequestReceivedAt"
  | "+users"
  | "-users"
  | "+notes"
  | "-notes";

export async function listKnownInstances(
  db: D1Database,
  options: { limit: number; sort?: string | null; host?: string },
): Promise<KnownInstance[]> {
  const [actorRows, postRows] = await batch(db, [
    orm(db)
      .select({
        domain: actors.domain,
        users: count(),
        firstSeen: min(actors.created_at),
        latestSeen: max(actors.updated_at),
      })
      .from(actors)
      .where(isNotNull(actors.domain))
      .groupBy(actors.domain),
    orm(db)
      .select({ domain: actors.domain, notes: count() })
      .from(posts)
      .innerJoin(actors, eq(posts.actor_id, actors.id))
      .where(and(isNotNull(actors.domain), eq(posts.visibility, "public")))
      .groupBy(actors.domain),
  ]);

  const notesByDomain = new Map(
    postRows.flatMap((row) =>
      row.domain == null ? [] : [[row.domain, row.notes] as const],
    ),
  );

  const instances = actorRows.flatMap((row) => {
    if (row.domain == null) return [];
    return [
      {
        domain: row.domain,
        users: row.users,
        notes: notesByDomain.get(row.domain) ?? 0,
        firstSeen: row.firstSeen ?? row.latestSeen ?? "",
        latestSeen: row.latestSeen ?? "",
      },
    ];
  });

  const sort = normalizeSort(options.sort);
  instances.sort((a, b) => compare(sort, a, b));
  const filtered =
    options.host == null
      ? instances
      : instances.filter(
          (instance) => instance.domain === options.host!.toLowerCase(),
        );
  return filtered.slice(0, options.limit);
}

function normalizeSort(sort: string | null | undefined): InstanceSort {
  switch (sort) {
    case "+users":
    case "-users":
    case "+notes":
    case "-notes":
    case "+latestRequestReceivedAt":
    case "-latestRequestReceivedAt":
      return sort;
    // The client uses this for the federation status bar; without request
    // telemetry the last actor activity is the closest equivalent.
    case "+pubSub":
    case "-pubSub":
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
    case "+latestRequestReceivedAt":
      return a.latestSeen.localeCompare(b.latestSeen);
    case "-latestRequestReceivedAt":
      return b.latestSeen.localeCompare(a.latestSeen);
  }
}
