// SPDX-License-Identifier: AGPL-3.0-or-later

import type {
  AtomicKvStore,
  KvKey,
  KvStoreCasEntry,
  KvStoreListEntry,
  KvStoreSetEntry,
  KvStoreSetOptions,
} from "@fedify/fedify/federation";

/**
 * Read-through isolate cache for Fedify's D1-backed KV store.
 *
 * Fedify caches remote JSON-LD documents and public keys in its KV store.
 * With `WorkersD1KvStore`, every hit is still a D1 query. These entries are
 * immutable for their TTL and safe to reuse within an isolate; volatile keys
 * (activity idempotence, nonces, circuit breakers, task deduplication, and
 * portable forwarding) are never served from this cache.
 */

const READ_CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 512;

const CACHEABLE_PREFIXES = new Set([
  "remoteDocument",
  "publicKey",
  "httpMessageSignaturesSpec",
]);

interface CacheEntry {
  value: unknown;
  expiresAt: number;
}

type DatabaseCache = Map<string, CacheEntry>;

let caches = new WeakMap<D1Database, DatabaseCache>();

function cacheFor(db: D1Database): DatabaseCache {
  let cache = caches.get(db);
  if (cache == null) {
    cache = new Map();
    caches.set(db, cache);
  }
  return cache;
}

function cacheable(key: KvKey): boolean {
  return (
    key.length >= 2 && key[0] === "_fedify" && CACHEABLE_PREFIXES.has(key[1]!)
  );
}

function encodedKey(key: KvKey): string {
  return JSON.stringify(key);
}

function evict(db: D1Database, keys: readonly KvKey[]): void {
  const cache = caches.get(db);
  if (cache == null) return;
  for (const key of keys) cache.delete(encodedKey(key));
}

/** Drops every cached Fedify KV entry for all D1 bindings (tests). */
export function clearFedifyReadCache(): void {
  caches = new WeakMap();
}

/** Evicts one key after a write that bypassed {@link CachedKvStore}. */
export function invalidateFedifyReadCache(db: D1Database, key: KvKey): void {
  evict(db, [key]);
}

/**
 * Atomic KV store wrapper that serves immutable Fedify cache entries from
 * isolate memory and delegates every mutation and volatile read to D1.
 */
export class CachedKvStore implements AtomicKvStore {
  readonly #inner: AtomicKvStore;
  readonly #db: D1Database;
  readonly #ttlMs: number;

  constructor(inner: AtomicKvStore, db: D1Database, ttlMs = READ_CACHE_TTL_MS) {
    this.#inner = inner;
    this.#db = db;
    this.#ttlMs = ttlMs;
  }

  async get<T = unknown>(key: KvKey): Promise<T | undefined> {
    if (!cacheable(key)) return await this.#inner.get<T>(key);

    const cache = cacheFor(this.#db);
    const id = encodedKey(key);
    const cached = cache.get(id);
    const now = Date.now();
    if (cached != null) {
      if (cached.expiresAt > now) return cached.value as T | undefined;
      cache.delete(id);
    }

    const value = await this.#inner.get<T>(key);
    if (value !== undefined) {
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest != null) cache.delete(oldest);
      }
      cache.set(id, { value, expiresAt: now + this.#ttlMs });
    }
    return value;
  }

  async set(key: KvKey, value: unknown, options?: KvStoreSetOptions) {
    await this.#inner.set(key, value, options);
    evict(this.#db, [key]);
  }

  async delete(key: KvKey): Promise<void> {
    await this.#inner.delete(key);
    evict(this.#db, [key]);
  }

  async cas(
    key: KvKey,
    expectedValue: unknown,
    newValue: unknown,
    options?: KvStoreSetOptions,
  ): Promise<boolean> {
    const ok = await this.#inner.cas(key, expectedValue, newValue, options);
    if (ok) evict(this.#db, [key]);
    return ok;
  }

  async getMany<T = unknown>(
    keys: readonly KvKey[],
  ): Promise<(T | undefined)[]> {
    const values = await this.#inner.getMany<T>(keys);
    const cache = cacheFor(this.#db);
    const now = Date.now();
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index]!;
      const value = values[index];
      if (!cacheable(key) || value === undefined) continue;
      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (oldest != null) cache.delete(oldest);
      }
      cache.set(encodedKey(key), { value, expiresAt: now + this.#ttlMs });
    }
    return values;
  }

  async setMany(entries: readonly KvStoreSetEntry[]): Promise<void> {
    await this.#inner.setMany(entries);
    evict(
      this.#db,
      entries.map((entry) => entry.key),
    );
  }

  async deleteMany(keys: readonly KvKey[]): Promise<void> {
    await this.#inner.deleteMany(keys);
    evict(this.#db, keys);
  }

  async casMany(entries: readonly KvStoreCasEntry[]): Promise<boolean> {
    const ok = await this.#inner.casMany(entries);
    if (ok) {
      evict(
        this.#db,
        entries.map((entry) => entry.key),
      );
    }
    return ok;
  }

  list(prefix?: KvKey): AsyncIterable<KvStoreListEntry> {
    return this.#inner.list(prefix);
  }
}
