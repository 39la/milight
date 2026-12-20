// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Capture-and-programmable peer for the local verification lab.
//
// Everything sent to https://sink.test (except /__health and /__control/*)
// is recorded with headers and raw body into $STATE_DIR/requests.jsonl.
// Responses are controlled by an ordered rule list:
//
//   curl -k https://sink.test/__control/rules \
//     -H 'content-type: application/json' \
//     -d '[{"method":"POST","path":"/users/bob/inbox","status":500,"body":"boom","times":1}]'
//
// Rule fields (all optional except that a rule must at least pick a response):
//   method, path, pathPrefix, bodyIncludes, headerIncludes: { name: text }
//   status (202), headers, body (any JSON value or string), delayMs, times
// Rules are matched in order; `times` limits how often a rule fires. With no
// matching rule the sink answers 202 {"ok":true}.

import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const PORT = Number(process.env.PORT ?? 8790);
const STATE_DIR = process.env.STATE_DIR ?? "/state";
const REQUESTS_FILE = path.join(STATE_DIR, "requests.jsonl");
const RULES_FILE = path.join(STATE_DIR, "rules.json");
const MAX_CAPTURES = 1000;
const MAX_BODY_BYTES = 4 * 1024 * 1024;
const MAX_DELAY_MS = 120_000;

mkdirSync(STATE_DIR, { recursive: true });

function loadCaptures() {
  if (!existsSync(REQUESTS_FILE)) return [];
  const captures = [];
  for (const line of readFileSync(REQUESTS_FILE, "utf8").split("\n")) {
    if (line.trim() === "") continue;
    try {
      captures.push(JSON.parse(line));
    } catch {
      // Ignore a torn line from an interrupted write.
    }
  }
  return captures.slice(-MAX_CAPTURES);
}

function loadRules() {
  if (!existsSync(RULES_FILE)) return [];
  try {
    const parsed = JSON.parse(readFileSync(RULES_FILE, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let captures = loadCaptures();
let rules = loadRules();
let sequence = 0;

function saveRules() {
  writeFileSync(RULES_FILE, `${JSON.stringify(rules, null, 2)}\n`);
}

function json(res, status, value, extraHeaders = {}) {
  const body = `${JSON.stringify(value)}\n`;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(
          Object.assign(new Error("request body too large"), { status: 413 }),
        );
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function headerValue(headers, name) {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value.join(", ") : (value ?? "");
}

function ruleMatches(rule, method, url, rawBody, headers) {
  if (rule.method != null && rule.method.toUpperCase() !== method) return false;
  if (rule.path != null && rule.path !== url.pathname) return false;
  if (rule.pathPrefix != null && !url.pathname.startsWith(rule.pathPrefix))
    return false;
  if (rule.bodyIncludes != null && !rawBody.includes(rule.bodyIncludes))
    return false;
  if (rule.headerIncludes != null) {
    for (const [name, text] of Object.entries(rule.headerIncludes)) {
      if (!headerValue(headers, name).includes(text)) return false;
    }
  }
  if (rule.remaining != null && rule.remaining <= 0) return false;
  return true;
}

function validateRules(input) {
  if (!Array.isArray(input)) throw new Error("expected a JSON array of rules");
  return input.map((rule, index) => {
    if (rule == null || typeof rule !== "object" || Array.isArray(rule)) {
      throw new Error(`rule[${index}] must be an object`);
    }
    const status = rule.status ?? 202;
    if (!Number.isInteger(status) || status < 200 || status > 599) {
      throw new Error(`rule[${index}].status must be an integer HTTP status`);
    }
    const delayMs = rule.delayMs ?? 0;
    if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > MAX_DELAY_MS) {
      throw new Error(
        `rule[${index}].delayMs must be between 0 and ${MAX_DELAY_MS}`,
      );
    }
    if (
      rule.times != null &&
      (!Number.isInteger(rule.times) || rule.times < 1)
    ) {
      throw new Error(`rule[${index}].times must be a positive integer`);
    }
    if (
      rule.headers != null &&
      (typeof rule.headers !== "object" || Array.isArray(rule.headers))
    ) {
      throw new Error(`rule[${index}].headers must be an object`);
    }
    const normalized = { ...rule, status, delayMs };
    delete normalized.remaining;
    if (rule.times != null) normalized.remaining = rule.times;
    return normalized;
  });
}

async function handleControl(req, res, url, rawBody) {
  if (req.method === "GET" && url.pathname === "/__health") {
    return json(res, 200, {
      ok: true,
      captures: captures.length,
      rules: rules.length,
    });
  }
  if (req.method === "POST" && url.pathname === "/__control/reset") {
    captures = [];
    rules = [];
    writeFileSync(REQUESTS_FILE, "");
    saveRules();
    return json(res, 200, { ok: true });
  }
  if (url.pathname === "/__control/requests" && req.method === "GET") {
    return json(res, 200, captures);
  }
  if (url.pathname === "/__control/requests" && req.method === "DELETE") {
    captures = [];
    writeFileSync(REQUESTS_FILE, "");
    return json(res, 200, { ok: true });
  }
  if (url.pathname === "/__control/rules" && req.method === "GET") {
    return json(res, 200, rules);
  }
  if (url.pathname === "/__control/rules" && req.method === "POST") {
    let parsed;
    try {
      parsed = JSON.parse(rawBody === "" ? "[]" : rawBody);
    } catch (error) {
      return json(res, 400, { error: `invalid JSON: ${String(error)}` });
    }
    try {
      rules = validateRules(Array.isArray(parsed) ? parsed : parsed?.rules);
    } catch (error) {
      return json(res, 400, { error: String(error) });
    }
    saveRules();
    return json(res, 200, { ok: true, rules });
  }
  return json(res, 404, { error: "unknown control endpoint" });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://sink.test");
  let rawBody;
  try {
    rawBody = await readBody(req);
  } catch (error) {
    return json(res, error.status ?? 400, {
      error: String(error.message ?? error),
    });
  }

  if (url.pathname === "/__health" || url.pathname.startsWith("/__control/")) {
    try {
      return await handleControl(req, res, url, rawBody);
    } catch (error) {
      return json(res, 500, { error: String(error) });
    }
  }

  const matchedIndex = rules.findIndex((rule) =>
    ruleMatches(rule, req.method ?? "GET", url, rawBody, req.headers),
  );
  const rule = matchedIndex >= 0 ? rules[matchedIndex] : null;
  let status = 202;
  let headers = {};
  let payload = { ok: true };
  let delayMs = 0;

  if (rule != null) {
    status = rule.status;
    headers = rule.headers ?? {};
    payload = rule.body !== undefined ? rule.body : null;
    delayMs = rule.delayMs ?? 0;
    if (rule.remaining != null) {
      rule.remaining -= 1;
      if (rule.remaining <= 0) rules.splice(matchedIndex, 1);
      saveRules();
    }
  }

  if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));

  let parsedBody = null;
  try {
    parsedBody = rawBody === "" ? null : JSON.parse(rawBody);
  } catch {
    // Keep the raw body only.
  }

  sequence += 1;
  const capture = {
    id: `${Date.now().toString(36)}-${sequence.toString(36)}`,
    receivedAt: new Date().toISOString(),
    method: req.method,
    host: req.headers.host ?? null,
    path: `${url.pathname}${url.search}`,
    pathname: url.pathname,
    headers: req.headers,
    body: rawBody,
    json: parsedBody,
    response: { status, matchedRule: matchedIndex >= 0 ? matchedIndex : null },
  };
  captures.push(capture);
  if (captures.length > MAX_CAPTURES) captures = captures.slice(-MAX_CAPTURES);
  appendFileSync(REQUESTS_FILE, `${JSON.stringify(capture)}\n`);

  let responseBody;
  let contentType;
  if (rule != null && rule.body === undefined) {
    responseBody = "";
  } else if (typeof payload === "string") {
    responseBody = payload;
    contentType = "text/plain; charset=utf-8";
  } else {
    responseBody = payload === null ? "" : `${JSON.stringify(payload)}\n`;
    contentType = "application/json; charset=utf-8";
  }
  const responseHeaders = { ...headers };
  if (
    contentType != null &&
    responseHeaders["content-type"] == null &&
    responseHeaders["Content-Type"] == null
  ) {
    responseHeaders["content-type"] = contentType;
  }
  if (res.writableEnded) return;
  try {
    res.writeHead(status, responseHeaders);
    res.end(responseBody);
  } catch {
    // The client went away (e.g. after a delay); the request is still recorded.
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(
    `sink listening on :${PORT}, state=${STATE_DIR}, captures=${captures.length}, rules=${rules.length}`,
  );
});
