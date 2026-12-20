// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, test } from "vitest";
import { generateKeyPairSync } from "node:crypto";

import { SINK, bootstrapUser, milightApi, waitFor, type Json } from "./lab.ts";

async function sinkJson(
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${SINK}${path}`, init);
  return { status: response.status, body: (await response.json()) as Json };
}

describe("lab sink", () => {
  test("captures requests and serves programmable responses", async () => {
    await sinkJson("/__control/reset", { method: "POST" });

    try {
      const rules = await sinkJson("/__control/rules", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          {
            method: "POST",
            path: "/users/demo/inbox",
            status: 500,
            body: { error: "boom" },
            times: 1,
          },
          { path: "/slow", body: "ok", delayMs: 250 },
        ]),
      });
      expect(rules.status).toBe(200);
      expect(rules.body.rules).toHaveLength(2);

      const first = await fetch(`${SINK}/users/demo/inbox?x=1`, {
        method: "POST",
        headers: {
          "content-type": "application/activity+json",
          "x-lab": "yes",
        },
        body: JSON.stringify({ type: "Follow" }),
      });
      expect(first.status).toBe(500);
      expect(await first.json()).toEqual({ error: "boom" });

      // `times: 1` consumed the first rule, so the same request falls through
      // to the default 202 response.
      const second = await fetch(`${SINK}/users/demo/inbox?x=1`, {
        method: "POST",
        headers: { "content-type": "application/activity+json" },
        body: JSON.stringify({ type: "Follow" }),
      });
      expect(second.status).toBe(202);

      const startedAt = Date.now();
      const slow = await fetch(`${SINK}/slow`);
      expect(slow.status).toBe(202);
      expect(await slow.text()).toBe("ok");
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(200);

      const { body: captures } = await sinkJson("/__control/requests");
      const requests = captures as unknown as Json[];
      expect(requests).toHaveLength(3);
      expect(requests[0]).toMatchObject({
        method: "POST",
        path: "/users/demo/inbox?x=1",
        body: JSON.stringify({ type: "Follow" }),
        json: { type: "Follow" },
        response: { status: 500, matchedRule: 0 },
      });
      expect(requests[0]!.headers["x-lab"]).toBe("yes");
      expect(requests[1]!.response).toEqual({ status: 202, matchedRule: null });
      expect(requests[2]!.response).toEqual({ status: 202, matchedRule: 0 });
    } finally {
      await sinkJson("/__control/reset", { method: "POST" });
    }

    const afterReset = await sinkJson("/__control/requests");
    expect(afterReset.body).toEqual([]);
  });

  test("milight resolves a programmable actor and sends a signed Follow to the sink", async () => {
    await sinkJson("/__control/reset", { method: "POST" });
    try {
      const actorName = `probe${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
      const actorUri = `${SINK}/users/${actorName}`;
      const { publicKey } = generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
      });
      const actor = {
        "@context": [
          "https://www.w3.org/ns/activitystreams",
          "https://w3id.org/security/v1",
        ],
        id: actorUri,
        type: "Person",
        preferredUsername: actorName,
        name: "Sink Probe",
        summary: "",
        inbox: `${actorUri}/inbox`,
        outbox: `${actorUri}/outbox`,
        followers: `${actorUri}/followers`,
        following: `${actorUri}/following`,
        url: `${SINK}/@${actorName}`,
        publicKey: {
          id: `${actorUri}#main-key`,
          owner: actorUri,
          publicKeyPem: publicKey,
        },
      };
      const jrd = {
        subject: `acct:${actorName}@sink.test`,
        links: [
          { rel: "self", type: "application/activity+json", href: actorUri },
        ],
      };
      const rules = await fetch(`${SINK}/__control/rules`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify([
          {
            method: "GET",
            path: "/.well-known/webfinger",
            headers: { "content-type": "application/jrd+json" },
            body: jrd,
          },
          {
            method: "GET",
            path: `/users/${actorName}`,
            headers: { "content-type": "application/activity+json" },
            body: actor,
          },
        ]),
      });
      expect(rules.status).toBe(200);

      const milightViewer = bootstrapUser("milight", "alice");
      const remote = await milightApi(
        "users/show",
        { username: actorName, host: "sink.test" },
        milightViewer.token,
      );
      expect(remote.uri).toBe(actorUri);

      await milightApi(
        "following/create",
        { userId: remote.id },
        milightViewer.token,
      );
      const captured = await waitFor(
        "milight to deliver a signed Follow to the sink inbox",
        async () => {
          const { body } = await sinkJson("/__control/requests");
          const requests = body as unknown as Json[];
          return (
            requests.find(
              (request) =>
                request.method === "POST" &&
                request.pathname === `/users/${actorName}/inbox`,
            ) ?? null
          );
        },
        { timeoutMs: 25_000 },
      );
      expect(captured.json.type).toBe("Follow");
      expect(captured.json.actor).toBe("https://milight.test/users/alice");
      expect(captured.json.object).toBe(actorUri);
      expect(captured.headers["content-type"]).toContain(
        "application/activity+json",
      );
      expect(captured.headers["signature-input"]).toContain("keyid=");
      expect(captured.headers["signature"]).toContain("sig1=");
      expect(captured.headers["content-digest"]).toContain("sha-256=");
    } finally {
      await sinkJson("/__control/reset", { method: "POST" });
    }
  });
});
