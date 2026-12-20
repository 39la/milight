import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { testConfig } from "../../config.dev.ts";
import {
  clearActorKeyPairsCache,
  encryptActorKeys,
  loadActorKeyPairsCached,
  type ActorKeyInput,
} from "../../src/ap/keys.ts";
import { orm } from "../../src/db/client.ts";
import { actor_keys } from "../../src/db/schema.ts";
import { createActorKeyJwks } from "../helpers/actor-keys.ts";
import { instrumentDb } from "../helpers/db-metrics.ts";
import { resetDb, seedUser } from "../helpers/db.ts";

const KEK = testConfig.userKek;

describe("cached actor key pairs", () => {
  beforeEach(async () => {
    clearActorKeyPairsCache();
    await resetDb(env.DB);
  });

  it("reuses decrypted Web Crypto keys without a second D1 read", async () => {
    const user = await seedUser(env.DB, { username: "key_cache" });
    const jwks: ActorKeyInput = await createActorKeyJwks();
    const encrypted = await encryptActorKeys(
      KEK,
      jwks,
      new Date().toISOString(),
    );
    await orm(env.DB)
      .insert(actor_keys)
      .values(encrypted.map((key) => ({ ...key, user_id: user.id })));

    const instrumented = instrumentDb(env.DB);
    instrumented.metrics.reset();
    const first = await loadActorKeyPairsCached(instrumented.db, user.id, KEK);
    expect(first).toHaveLength(2);
    expect(instrumented.metrics.requests).toBeGreaterThan(0);

    instrumented.metrics.reset();
    const second = await loadActorKeyPairsCached(instrumented.db, user.id, KEK);
    expect(second).toHaveLength(2);
    expect(second[0]?.privateKey).toBe(first[0]?.privateKey);
    expect(instrumented.metrics.requests).toBe(0);

    clearActorKeyPairsCache();
    instrumented.metrics.reset();
    await loadActorKeyPairsCached(instrumented.db, user.id, KEK);
    expect(instrumented.metrics.requests).toBeGreaterThan(0);
  });
});
