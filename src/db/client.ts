import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import type { BatchItem, BatchResponse } from "drizzle-orm/batch";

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

/**
 * Runs independent reads/writes in one D1 round trip.
 *
 * Prefer this whenever a read model needs two or more queries: D1 latency is
 * dominated by the round trip, not by SQL execution. The batch is a single D1
 * transaction, so a failing statement rolls the whole batch back.
 */
export type Query = BatchItem<"sqlite">;

export async function batch<U extends Query, T extends Readonly<[U, ...U[]]>>(
  db: D1Database,
  queries: T,
): Promise<BatchResponse<T>> {
  if (queries.length === 1) {
    const result = await (queries[0] as unknown as PromiseLike<unknown>);
    return [result] as unknown as BatchResponse<T>;
  }
  return await orm(db).batch(queries);
}

/** Runs a list of queries and returns their raw row arrays. */
export async function batchRows<T>(
  db: D1Database,
  queries: Query[],
): Promise<T[][]> {
  if (queries.length === 0) return [];
  const results = await batch(db, queries as [Query, ...Query[]]);
  return results as unknown as T[][];
}

/**
 * Splits values so an `inArray` stays under D1's bound-parameter limit.
 *
 * The default leaves room for the other placeholders in the statement.
 */
export function chunk<T>(values: T[], size = 90): T[][] {
  if (size < 1) throw new Error("chunk size must be positive");
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

/** Expands a query over chunks of values, for use with `batchRows`. */
export function chunked<T, Q>(values: T[], build: (chunk: T[]) => Q): Q[] {
  return chunk(values).map(build);
}
