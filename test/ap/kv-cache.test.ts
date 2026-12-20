import { describe, expect, it } from "vite-plus/test";
import type {
  AtomicKvStore,
  KvKey,
  KvStoreCasEntry,
  KvStoreListEntry,
  KvStoreSetEntry,
  KvStoreSetOptions,
} from "@fedify/fedify/federation";

import {
  CachedKvStore,
  clearFedifyReadCache,
  invalidateFedifyReadCache,
} from "../../src/ap/kv-cache.ts";

class FakeAtomicKvStore implements AtomicKvStore {
  readonly data = new Map<string, unknown>();
  readonly getCalls: string[] = [];

  private id(key: KvKey): string {
    return JSON.stringify(key);
  }

  async get<T = unknown>(key: KvKey): Promise<T | undefined> {
    const id = this.id(key);
    this.getCalls.push(id);
    return this.data.get(id) as T | undefined;
  }

  async set(
    key: KvKey,
    value: unknown,
    _options?: KvStoreSetOptions,
  ): Promise<void> {
    this.data.set(this.id(key), value);
  }

  async delete(key: KvKey): Promise<void> {
    this.data.delete(this.id(key));
  }

  async cas(
    key: KvKey,
    expectedValue: unknown,
    newValue: unknown,
    _options?: KvStoreSetOptions,
  ): Promise<boolean> {
    const id = this.id(key);
    if (JSON.stringify(this.data.get(id)) !== JSON.stringify(expectedValue)) {
      return false;
    }
    if (newValue === undefined) this.data.delete(id);
    else this.data.set(id, newValue);
    return true;
  }

  async getMany<T = unknown>(
    keys: readonly KvKey[],
  ): Promise<(T | undefined)[]> {
    return await Promise.all(keys.map((key) => this.get<T>(key)));
  }

  async setMany(entries: readonly KvStoreSetEntry[]): Promise<void> {
    for (const entry of entries) await this.set(entry.key, entry.value);
  }

  async deleteMany(keys: readonly KvKey[]): Promise<void> {
    for (const key of keys) await this.delete(key);
  }

  async casMany(entries: readonly KvStoreCasEntry[]): Promise<boolean> {
    for (const entry of entries) {
      const ok = await this.cas(entry.key, entry.expectedValue, entry.newValue);
      if (!ok) return false;
    }
    return true;
  }

  async *list(_prefix?: KvKey): AsyncIterable<KvStoreListEntry> {
    for (const [key, value] of this.data) {
      yield { key: JSON.parse(key) as KvKey, value };
    }
  }
}

function makeStore(ttlMs = 30_000) {
  clearFedifyReadCache();
  const inner = new FakeAtomicKvStore();
  const db = {} as D1Database;
  const store = new CachedKvStore(inner, db, ttlMs);
  return { inner, db, store };
}

describe("CachedKvStore", () => {
  it("caches immutable Fedify documents and public keys in isolate memory", async () => {
    const { inner, store } = makeStore();
    const key: KvKey = [
      "_fedify",
      "remoteDocument",
      "https://example.test/actor",
    ];
    inner.data.set(JSON.stringify(key), { id: "https://example.test/actor" });

    expect(await store.get(key)).toEqual({ id: "https://example.test/actor" });
    expect(await store.get(key)).toEqual({ id: "https://example.test/actor" });
    expect(inner.getCalls).toHaveLength(1);

    const publicKey: KvKey = [
      "_fedify",
      "publicKey",
      "3",
      "https://example.test/key",
    ];
    inner.data.set(JSON.stringify(publicKey), { kty: "OKP" });
    expect(await store.get(publicKey)).toEqual({ kty: "OKP" });
    expect(await store.get(publicKey)).toEqual({ kty: "OKP" });
    expect(inner.getCalls).toHaveLength(2);
  });

  it("does not serve volatile KV prefixes from the isolate cache", async () => {
    const { inner, store } = makeStore();
    const key: KvKey = ["_fedify", "activityIdempotence", "activity-1"];
    inner.data.set(JSON.stringify(key), true);

    expect(await store.get(key)).toBe(true);
    expect(await store.get(key)).toBe(true);
    expect(inner.getCalls).toHaveLength(2);
  });

  it("evicts cached entries on set, delete, cas, and explicit invalidation", async () => {
    const { inner, db, store } = makeStore();
    const key: KvKey = [
      "_fedify",
      "remoteDocument",
      "https://example.test/doc",
    ];
    inner.data.set(JSON.stringify(key), 1);

    expect(await store.get(key)).toBe(1);
    await store.set(key, 2);
    expect(await store.get(key)).toBe(2);
    expect(await store.get(key)).toBe(2);
    expect(inner.getCalls).toHaveLength(2);

    await store.delete(key);
    expect(await store.get(key)).toBeUndefined();

    inner.data.set(JSON.stringify(key), 3);
    expect(await store.get(key)).toBe(3);
    expect(await store.cas(key, 3, 4)).toBe(true);
    expect(await store.get(key)).toBe(4);
    expect(inner.getCalls).toHaveLength(5);

    invalidateFedifyReadCache(db, key);
    inner.data.set(JSON.stringify(key), 5);
    expect(await store.get(key)).toBe(5);
    expect(inner.getCalls).toHaveLength(6);
  });

  it("expires entries after the wrapper TTL", async () => {
    const { inner, store } = makeStore(0);
    const key: KvKey = [
      "_fedify",
      "httpMessageSignaturesSpec",
      "https://example.test",
    ];
    inner.data.set(JSON.stringify(key), "spec");

    expect(await store.get(key)).toBe("spec");
    expect(await store.get(key)).toBe("spec");
    expect(inner.getCalls).toHaveLength(2);
  });
});
