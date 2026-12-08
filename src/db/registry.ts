import { and, asc, eq } from "drizzle-orm";

import { orm } from "./client.ts";
import { registry_items } from "./schema.ts";
import { insertSchemas, parseRow } from "./validation.ts";

/**
 * Misskey's account registry (`i/registry/*`).
 *
 * Values are JSON documents scoped by an array of strings. The array is
 * serialized into the primary key so lookups stay a single `WHERE` clause.
 */

export interface RegistryItem {
  scope: string[];
  key: string;
  value: unknown;
  updated_at: string;
}

function scopeKey(scope: readonly string[]): string {
  return JSON.stringify(scope);
}

function toItem(row: typeof registry_items.$inferSelect): RegistryItem {
  return {
    scope: JSON.parse(row.scope) as string[],
    key: row.key,
    value: row.value,
    updated_at: row.updated_at,
  };
}

export async function listRegistryItems(
  db: D1Database,
  userId: string,
  scope: readonly string[],
): Promise<RegistryItem[]> {
  const rows = await orm(db)
    .select()
    .from(registry_items)
    .where(
      and(
        eq(registry_items.user_id, userId),
        eq(registry_items.scope, scopeKey(scope)),
      ),
    )
    .orderBy(asc(registry_items.key));
  return rows.map(toItem);
}

/** Distinct scopes for `i/registry/scopes-with-domain`. */
export async function listRegistryScopes(
  db: D1Database,
  userId: string,
): Promise<string[][]> {
  const rows = await orm(db)
    .selectDistinct({ scope: registry_items.scope })
    .from(registry_items)
    .where(eq(registry_items.user_id, userId))
    .orderBy(asc(registry_items.scope));
  return rows.map((row) => JSON.parse(row.scope) as string[]);
}

export async function findRegistryItem(
  db: D1Database,
  userId: string,
  scope: readonly string[],
  key: string,
): Promise<RegistryItem | null> {
  const row = await orm(db)
    .select()
    .from(registry_items)
    .where(
      and(
        eq(registry_items.user_id, userId),
        eq(registry_items.scope, scopeKey(scope)),
        eq(registry_items.key, key),
      ),
    )
    .get();
  return row == null ? null : toItem(row);
}

export async function setRegistryItem(
  db: D1Database,
  userId: string,
  scope: readonly string[],
  key: string,
  value: unknown,
  now = new Date(),
): Promise<void> {
  const updated_at = now.toISOString();
  await orm(db)
    .insert(registry_items)
    .values(
      parseRow(insertSchemas.registryItem, {
        user_id: userId,
        scope: scopeKey(scope),
        key,
        value,
        updated_at,
      }),
    )
    .onConflictDoUpdate({
      target: [
        registry_items.user_id,
        registry_items.scope,
        registry_items.key,
      ],
      set: { value, updated_at },
    });
}

export async function removeRegistryItem(
  db: D1Database,
  userId: string,
  scope: readonly string[],
  key: string,
): Promise<boolean> {
  const deleted = await orm(db)
    .delete(registry_items)
    .where(
      and(
        eq(registry_items.user_id, userId),
        eq(registry_items.scope, scopeKey(scope)),
        eq(registry_items.key, key),
      ),
    )
    .returning({ key: registry_items.key });
  return deleted.length > 0;
}
