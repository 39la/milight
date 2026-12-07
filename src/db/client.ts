import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";

export type Database = DrizzleD1Database;

/**
 * Returns a Drizzle client for a D1 binding.
 *
 * Workers hand out a binding object per invocation, so the cache is keyed by
 * the binding itself. Creating a client is cheap either way; the cache only
 * keeps repeated calls within one request from allocating new wrappers.
 */
const clients = new WeakMap<D1Database, Database>();

export function orm(db: D1Database): Database {
  const cached = clients.get(db);
  if (cached != null) return cached;

  const client = drizzle(db);
  clients.set(db, client);
  return client;
}
