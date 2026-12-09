/**
 * Profiles a deployed Worker while a local load generator hits a chosen
 * endpoint.
 *
 *   bun run profile:prod -- --url https://... --token "$TOKEN"
 *   bun run profile:prod -- --url https://... --path /api/meta --method POST
 *   bun run profile:prod -- --url https://... --path /api/notes/timeline \
 *     --token "$TOKEN" --concurrency 8 --duration 15
 *
 * `cf workers versions profile` only samples while the isolate is executing
 * requests. This script starts the load first, waits for the warmup, then runs
 * the profile for `--duration` seconds and writes the raw pprof bytes.
 *
 * Use a full version UUID when a prefix returns "No recent executions". Prefer
 * a CPU-heavy endpoint (`/api/notes/timeline` with `--token`) over `/api/meta`;
 * the latter can produce a nearly empty profile.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { config as deployConfig } from "../config.ts";

interface Header {
  name: string;
  value: string;
}

interface Options {
  url: string;
  version: string;
  worker: string;
  profileType: "cpu" | "heap";
  path: string;
  method: string;
  body: Record<string, unknown>;
  token: string | undefined;
  headers: Header[];
  concurrency: number;
  warmupMs: number;
  durationMs: number;
  out: string;
}

const args = process.argv.slice(2);

if (args.includes("--help") || args.includes("-h")) {
  console.log(`Usage: bun run profile:prod -- --url <url> [options]

Loads an endpoint and profiles a deployed Worker while the load runs.

Options:
  --url <url>             Base URL (or INSTANCE_ORIGIN)
  --path <path>           Endpoint to hit (default: /api/meta)
  --method <method>       HTTP method (default: POST)
  --body <json>           JSON body (default: {})
  --token <token>         Misskey token, added as "i" to a POST body
  --header <name:value>   Extra header; repeatable
  --version <id>          Version UUID or latest-deployed (default)
  --worker <name>         Worker name (default: config worker name)
  --profile-type <type>   cpu or heap (default: cpu)
  --concurrency <n>       Parallel load requests (default: 4)
  --warmup <seconds>      Load warmup before profiling (default: 3)
  --duration <seconds>    Profile duration, 1-50 (default: 10)
  --out <path>            Output .pprof path

ACCESS_CLIENT_ID / ACCESS_CLIENT_SECRET are sent as Access service token
headers when both are set.`);
  process.exit(0);
}

function flag(name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(flag(name) ?? fallback);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return value;
}

function headersFromArgs(): Header[] {
  const headers: Header[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--header") continue;
    const raw = args[i + 1];
    if (raw == null) throw new Error("--header needs name: value");
    const separator = raw.indexOf(":");
    if (separator < 0) throw new Error(`invalid header: ${raw}`);
    headers.push({
      name: raw.slice(0, separator).trim(),
      value: raw.slice(separator + 1).trim(),
    });
  }
  return headers;
}

function parseBody(raw: string | undefined): Record<string, unknown> {
  if (raw == null) return {};
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value == null || Array.isArray(value)) {
    throw new Error("--body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

const config = deployConfig.production;
const profileType = (flag("--profile-type") ?? "cpu") as "cpu" | "heap";
if (profileType !== "cpu" && profileType !== "heap") {
  throw new Error("--profile-type must be cpu or heap");
}

const url = flag("--url") ?? process.env.INSTANCE_ORIGIN;
if (url == null || url === "") {
  throw new Error("--url or INSTANCE_ORIGIN is required");
}

const durationMs = positiveInt("--duration", 10) * 1000;
if (durationMs < 1000 || durationMs > 50_000) {
  throw new Error("--duration must be between 1 and 50 seconds");
}

const options: Options = {
  url: url.replace(/\/$/, ""),
  version: flag("--version") ?? "latest-deployed",
  worker: flag("--worker") ?? config.workerName,
  profileType,
  path: flag("--path") ?? "/api/meta",
  method: (flag("--method") ?? "POST").toUpperCase(),
  body: parseBody(flag("--body")),
  token: flag("--token") ?? process.env.MISSKEY_TOKEN,
  headers: headersFromArgs(),
  concurrency: positiveInt("--concurrency", 4),
  warmupMs: positiveInt("--warmup", 3) * 1000,
  durationMs,
  out:
    flag("--out") ??
    path.join(
      ".saqula/metrics",
      `prod-${profileType}-${new Date().toISOString().replaceAll(/[:.]/g, "-")}.pprof`,
    ),
};

if (options.concurrency < 1) {
  throw new Error("--concurrency must be at least 1");
}

const accessId = process.env.ACCESS_CLIENT_ID;
const accessSecret = process.env.ACCESS_CLIENT_SECRET;
if (accessId != null && accessSecret != null) {
  options.headers.push(
    { name: "CF-Access-Client-Id", value: accessId },
    { name: "CF-Access-Client-Secret", value: accessSecret },
  );
}

if (
  options.token != null &&
  options.method !== "GET" &&
  options.method !== "HEAD"
) {
  options.body.i = options.token;
}

interface LatencyStats {
  requests: number;
  errors: number;
  latencies: number[];
}

function buildRequest(): RequestInit {
  const headers = new Headers();
  for (const header of options.headers) headers.set(header.name, header.value);
  const hasBody = options.method !== "GET" && options.method !== "HEAD";
  if (hasBody && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return {
    method: options.method,
    headers,
    body: hasBody ? JSON.stringify(options.body) : undefined,
  };
}

async function hit(signal: AbortSignal): Promise<{ ms: number; ok: boolean }> {
  const started = performance.now();
  try {
    const response = await fetch(`${options.url}${options.path}`, {
      ...buildRequest(),
      signal,
    });
    await response.arrayBuffer();
    return { ms: performance.now() - started, ok: response.ok };
  } catch {
    return { ms: performance.now() - started, ok: false };
  }
}

async function loadUntil(
  stopAt: number,
  stats: LatencyStats,
  signal: AbortSignal,
): Promise<void> {
  while (Date.now() < stopAt && !signal.aborted) {
    const result = await hit(signal);
    if (signal.aborted) break;
    stats.requests += 1;
    if (!result.ok) stats.errors += 1;
    stats.latencies.push(result.ms);
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const index = Math.min(
    values.length - 1,
    Math.max(0, Math.ceil((p / 100) * values.length) - 1),
  );
  return values[index] ?? 0;
}

function printLoad(
  label: string,
  stats: LatencyStats,
  elapsedMs: number,
): void {
  const sorted = [...stats.latencies].sort((a, b) => a - b);
  const rps = elapsedMs === 0 ? 0 : (stats.requests / elapsedMs) * 1000;
  console.log(
    `${label}: ${stats.requests} requests (${rps.toFixed(1)} req/s), ${stats.errors} errors`,
  );
  console.log(
    `  latency avg ${(sorted.reduce((sum, value) => sum + value, 0) / Math.max(1, sorted.length)).toFixed(1)}ms` +
      ` p50 ${percentile(sorted, 50).toFixed(1)}ms` +
      ` p99 ${percentile(sorted, 99).toFixed(1)}ms` +
      ` max ${(sorted.at(-1) ?? 0).toFixed(1)}ms`,
  );
}

let currentChild: ChildProcess | null = null;

async function runProfile(): Promise<{ bytes: Buffer; stderr: string }> {
  const profileArgs = [
    "workers",
    "versions",
    "profile",
    options.version,
    "--worker",
    options.worker,
    "--profile-type",
    options.profileType,
    "--duration-ms",
    String(options.durationMs),
  ];
  console.log(`cf ${profileArgs.join(" ")}`);
  return await new Promise((resolve, reject) => {
    const child = spawn("cf", profileArgs, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    currentChild = child;
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      currentChild = null;
      if (code !== 0) {
        reject(new Error(`cf profile exited with ${code}: ${stderr}`));
        return;
      }
      resolve({ bytes: Buffer.concat(chunks), stderr });
    });
  });
}

async function main(): Promise<void> {
  await mkdir(path.dirname(options.out), { recursive: true });

  const controller = new AbortController();
  const stats: LatencyStats = { requests: 0, errors: 0, latencies: [] };
  const loadStart = Date.now();
  const loadStop = loadStart + options.warmupMs + options.durationMs + 5000;
  const workers = Array.from({ length: options.concurrency }, () =>
    loadUntil(loadStop, stats, controller.signal),
  );

  process.once("SIGINT", () => {
    controller.abort();
    currentChild?.kill("SIGTERM");
    process.exitCode = 130;
  });

  try {
    console.log(
      `load: ${options.method} ${options.url}${options.path} ` +
        `${options.concurrency} parallel, warmup ${options.warmupMs / 1000}s, profile ${options.durationMs / 1000}s`,
    );
    await new Promise((resolve) => setTimeout(resolve, options.warmupMs));
    const { bytes } = await runProfile();
    controller.abort();
    await writeFile(options.out, bytes);
    console.log(`profile: ${options.out} (${bytes.byteLength} bytes)`);
    if (bytes.byteLength < 200) {
      console.warn(
        "profile looks empty; increase --warmup or --duration, or use a CPU-heavy endpoint such as /api/notes/timeline",
      );
    }
  } finally {
    controller.abort();
    await Promise.allSettled(workers);
    printLoad("load", stats, Date.now() - loadStart);
  }
}

await main();
