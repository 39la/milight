// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vite-plus/test";

import type { Env } from "../../src/env.ts";
import {
  hostMatchesRpId,
  relatedOriginsFor,
  relyingParty,
} from "../../src/lib/webauthn.ts";

const REQUEST = new Request("https://milight.example.com/login");

describe("relyingParty", () => {
  it("derives the RP ID and name from the canonical origin", () => {
    const env = {
      INSTANCE_ORIGIN: "https://milight.example.com",
      INSTANCE_NAME: "Milight",
    } as Env;
    expect(relyingParty(env, REQUEST)).toEqual({
      origin: "https://milight.example.com",
      rpId: "milight.example.com",
      rpName: "Milight",
      origins: ["https://milight.example.com"],
      relatedOrigins: [],
    });
  });

  it("accepts configured origins and connects only the uncovered ones", () => {
    const env = {
      INSTANCE_ORIGIN: "https://milight.example.com",
      PASSKEY_RP_ID: "milight.example.com",
      PASSKEY_RP_NAME: "Example",
      PASSKEY_ALLOWED_ORIGINS: JSON.stringify([
        "https://app.milight.example.com",
        "https://milight.example.com/",
        "https://milight.example.workers.dev",
      ]),
    } as Env;
    expect(relyingParty(env, REQUEST)).toEqual({
      origin: "https://milight.example.com",
      rpId: "milight.example.com",
      rpName: "Example",
      origins: [
        "https://milight.example.com",
        "https://app.milight.example.com",
        "https://milight.example.workers.dev",
      ],
      relatedOrigins: ["https://milight.example.workers.dev"],
    });
  });

  it("always includes the canonical origin", () => {
    const env = {
      INSTANCE_ORIGIN: "https://milight.example.com",
      PASSKEY_ALLOWED_ORIGINS: JSON.stringify([
        "https://milight.example.workers.dev",
      ]),
    } as Env;
    expect(relyingParty(env, REQUEST).origins).toEqual([
      "https://milight.example.com",
      "https://milight.example.workers.dev",
    ]);
  });

  it("rejects an RP ID that is not a hostname", () => {
    const env = {
      INSTANCE_ORIGIN: "https://milight.example.com",
      PASSKEY_RP_ID: "https://milight.example.com",
    } as Env;
    expect(() => relyingParty(env, REQUEST)).toThrow(/PASSKEY_RP_ID/);
  });

  it("rejects a malformed allowed-origin binding", () => {
    const env = {
      INSTANCE_ORIGIN: "https://milight.example.com",
      PASSKEY_ALLOWED_ORIGINS: "https://milight.example.workers.dev",
    } as Env;
    expect(() => relyingParty(env, REQUEST)).toThrow(/PASSKEY_ALLOWED_ORIGINS/);
  });

  it("rejects an insecure non-local origin", () => {
    const env = {
      INSTANCE_ORIGIN: "http://milight.example.com",
    } as Env;
    expect(() => relyingParty(env, REQUEST)).toThrow(/https origin/);
  });

  it("allows http on loopback for development", () => {
    const env = { INSTANCE_ORIGIN: "http://localhost:8787" } as Env;
    expect(relyingParty(env, REQUEST).rpId).toBe("localhost");
  });
});

describe("hostMatchesRpId", () => {
  it("matches the RP ID and its subdomains only", () => {
    expect(hostMatchesRpId("example.com", "example.com")).toBe(true);
    expect(hostMatchesRpId("example.com", "app.example.com")).toBe(true);
    expect(hostMatchesRpId("example.com", "notexample.com")).toBe(false);
    expect(hostMatchesRpId("milight.example.com", "example.com")).toBe(false);
  });
});

describe("relatedOriginsFor", () => {
  it("keeps the order and drops covered origins", () => {
    expect(
      relatedOriginsFor("example.com", [
        "https://example.com",
        "https://app.example.com",
        "https://example.co.uk",
        "https://other.example",
      ]),
    ).toEqual(["https://example.co.uk", "https://other.example"]);
  });
});
