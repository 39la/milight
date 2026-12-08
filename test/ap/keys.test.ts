import { describe, expect, it } from "vite-plus/test";

import { loadConfig } from "../../config.ts";
import {
  encryptActorKeys,
  loadActorKeyPairs,
  type ActorKeyInput,
} from "../../src/ap/keys.ts";
import { createActorKeyJwks } from "../helpers/actor-keys.ts";

const KEK = loadConfig("test").test.userKek;

describe("actor keys", () => {
  it("encrypts client JWKs and imports them back for signing", async () => {
    const jwks: ActorKeyInput = await createActorKeyJwks();
    const createdAt = new Date().toISOString();
    const encrypted = await encryptActorKeys(KEK, jwks, createdAt);
    expect(encrypted.map((key) => key.key_type)).toEqual(["rsa", "ed25519"]);

    const rows = encrypted.map((key, index) => ({
      id: `key-${index}`,
      user_id: "user",
      ...key,
    }));
    const pairs = await loadActorKeyPairs(rows, KEK);
    expect(pairs).toHaveLength(2);

    for (const pair of pairs) {
      expect(pair.privateKey.usages).toContain("sign");
      expect(pair.publicKey.usages).toContain("verify");

      const data = new TextEncoder().encode("signed payload");
      const algorithm =
        pair.privateKey.algorithm.name === "RSASSA-PKCS1-v1_5"
          ? { name: "RSASSA-PKCS1-v1_5" }
          : { name: "Ed25519" };
      const signature = await crypto.subtle.sign(
        algorithm,
        pair.privateKey,
        data,
      );
      expect(
        await crypto.subtle.verify(algorithm, pair.publicKey, signature, data),
      ).toBe(true);
    }
  });

  it("rejects a client key with a mismatched modulus", async () => {
    const jwks: ActorKeyInput = await createActorKeyJwks();
    const broken = {
      ...jwks,
      rsa: { ...jwks.rsa, n: "AQAB" },
    };
    await expect(
      encryptActorKeys(KEK, broken, new Date().toISOString()),
    ).rejects.toThrow(/invalid RSA|at least 2048 bits/);
  });
});
