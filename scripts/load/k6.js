/**
 * k6 load test for the HTTP surface.
 *
 *   k6 run scripts/load/k6.js
 *   BASE_URL=https://fedifaas.example k6 run scripts/load/k6.js
 *
 * `MISSKEY_TOKEN` skips the setup signup. Without it, setup creates one user
 * for the authenticated scenarios (and leaves that user behind).
 *
 * Access:
 *   ACCESS_CLIENT_ID / ACCESS_CLIENT_SECRET are sent as service-token headers
 *   when both are set.
 */

import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = (__ENV.BASE_URL || "http://localhost:8787").replace(/\/$/, "");
const DURATION = __ENV.DURATION || "10s";
const P95 = __ENV.K6_P95 || "1000";

const headers = { "content-type": "application/json" };
if (__ENV.ACCESS_CLIENT_ID && __ENV.ACCESS_CLIENT_SECRET) {
  headers["CF-Access-Client-Id"] = __ENV.ACCESS_CLIENT_ID;
  headers["CF-Access-Client-Secret"] = __ENV.ACCESS_CLIENT_SECRET;
}

export const options = {
  scenarios: {
    meta: {
      executor: "constant-vus",
      exec: "readMeta",
      vus: Number(__ENV.META_VUS || 5),
      duration: DURATION,
      tags: { endpoint: "meta" },
    },
    timeline: {
      executor: "constant-vus",
      exec: "readTimeline",
      vus: Number(__ENV.TIMELINE_VUS || 5),
      duration: DURATION,
      startTime: "1s",
      tags: { endpoint: "timeline" },
    },
    write: {
      executor: "constant-vus",
      exec: "writeNote",
      vus: Number(__ENV.WRITE_VUS || 1),
      duration: DURATION,
      startTime: "2s",
      tags: { endpoint: "create" },
    },
  },
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: [`p(95)<${P95}`],
  },
};

export function setup() {
  if (__ENV.MISSKEY_TOKEN) return { token: __ENV.MISSKEY_TOKEN };
  const username = `k6_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  const response = http.post(
    `${BASE_URL}/api/signup`,
    JSON.stringify({ username }),
    { headers, tags: { endpoint: "signup" } },
  );
  if (response.status !== 200) {
    throw new Error(
      `k6 setup signup failed: ${response.status} ${response.body}`,
    );
  }
  return { token: response.json("token") };
}

export function readMeta() {
  const response = http.post(`${BASE_URL}/api/meta`, "{}", {
    headers,
    tags: { endpoint: "meta" },
  });
  check(response, { "meta status is 200": (r) => r.status === 200 });
}

export function readTimeline(data) {
  const response = http.post(
    `${BASE_URL}/api/notes/timeline`,
    JSON.stringify({ i: data.token, limit: 20 }),
    { headers, tags: { endpoint: "timeline" } },
  );
  check(response, {
    "timeline status is 200": (r) => r.status === 200,
    "timeline is an array": (r) => Array.isArray(r.json()),
  });
  sleep(0.1);
}

export function writeNote(data) {
  const text = `k6 ${__VU}-${__ITER}`;
  const created = http.post(
    `${BASE_URL}/api/notes/create`,
    JSON.stringify({ i: data.token, text }),
    { headers, tags: { endpoint: "create" } },
  );
  check(created, { "create status is 200": (r) => r.status === 200 });

  if (created.status !== 200) return;
  const noteId = created.json("createdNote.id");
  if (!noteId) return;

  const deleted = http.post(
    `${BASE_URL}/api/notes/delete`,
    JSON.stringify({ i: data.token, noteId }),
    { headers, tags: { endpoint: "delete" } },
  );
  check(deleted, { "delete status is 200": (r) => r.status === 200 });
  sleep(0.2);
}
