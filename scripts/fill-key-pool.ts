/**
 * Fills the pre-generated actor key pool.
 *
 * RSA key generation does not fit the Workers Free CPU budget, so registration
 * claims a pair from this pool instead. Run this after applying migrations:
 *
 *   bun scripts/fill-key-pool.ts --local
 *   PRODUCTION_D1_ID=<id> USER_KEK=<base64> bun scripts/fill-key-pool.ts --remote
 *
 * USER_KEK is read from the environment or, when absent, from
 * `.dev.vars.preview`. The script never prints key material.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { ulid } from "ulid";

import { generateEncryptedActorKeys } from "../src/ap/keys.ts";

const LOCAL_D1_ID = "1fb5df24-714c-4c1b-8caf-0de2abc3d456";
const args = process.argv.slice(2);

function flag(name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function readEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch {
    return values;
  }
  for (const line of source.split("\n")) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match?.[1] != null) values[match[1]] = match[2] ?? "";
  }
  return values;
}

const local = args.includes("--local");
const remote = args.includes("--remote");
if (local === remote) {
  throw new Error("pass exactly one of --local or --remote");
}

const database =
  flag("--db") ?? (local ? LOCAL_D1_ID : process.env.PRODUCTION_D1_ID);
if (database == null) {
  throw new Error("set PRODUCTION_D1_ID or pass --db <id> for --remote");
}

const target = Number(flag("--target") ?? 20);
if (!Number.isInteger(target) || target < 1) {
  throw new Error("--target must be a positive integer");
}

const kek =
  process.env.USER_KEK ??
  readEnvFile(".dev.vars.preview").USER_KEK ??
  readEnvFile(".dev.vars").USER_KEK;
if (kek == null) {
  throw new Error("USER_KEK is not set");
}

function d1(sql: string): unknown {
  const output = execFileSync(
    "bunx",
    ["cf", "d1", "raw", database!, ...(local ? ["--local"] : []), "--sql", sql],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  const start = output.indexOf("[");
  if (start === -1)
    throw new Error(`unexpected d1 output: ${output.slice(0, 200)}`);
  return JSON.parse(output.slice(start));
}

function rows(result: unknown): unknown[][] {
  const first = Array.isArray(result) ? result[0] : null;
  if (first == null || typeof first !== "object") return [];
  const results = (first as { results?: { rows?: unknown[][] } }).results;
  return results?.rows ?? [];
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

const before = rows(
  d1("select count(*) from actor_key_pool where claimed_at is null"),
)[0]?.[0];
const unclaimed = typeof before === "number" ? before : Number(before ?? 0);
const needed = Math.max(0, target - unclaimed);
console.log(
  `actor_key_pool: ${unclaimed} unclaimed, target ${target}, generating ${needed}`,
);

for (let offset = 0; offset < needed; offset += 10) {
  const now = new Date().toISOString();
  const values: string[] = [];
  for (let i = 0; i < Math.min(10, needed - offset); i++) {
    const keys = await generateEncryptedActorKeys(kek, now);
    const rsa = keys.find((key) => key.key_type === "rsa");
    const ed25519 = keys.find((key) => key.key_type === "ed25519");
    if (rsa == null || ed25519 == null) {
      throw new Error(
        "generateEncryptedActorKeys did not return both key types",
      );
    }
    values.push(
      `(${[
        sqlString(ulid()),
        sqlString(rsa.public_jwk),
        sqlString(rsa.private_jwk),
        sqlString(ed25519.public_jwk),
        sqlString(ed25519.private_jwk),
        sqlString(now),
      ].join(", ")})`,
    );
  }
  d1(
    `insert into actor_key_pool
       (id, rsa_public_jwk, rsa_private_jwk,
        ed25519_public_jwk, ed25519_private_jwk, created_at)
     values ${values.join(", ")}`,
  );
  console.log(`inserted ${offset + values.length}/${needed}`);
}

console.log("done");
