import { and, count, eq, inArray, isNotNull, max, min } from "drizzle-orm";

import { batch, orm } from "../client.ts";
import { actors, instances, posts } from "../schema.ts";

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
