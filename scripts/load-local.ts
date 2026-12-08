/**
 * Small local load generator for `cf dev`.
 *
 *   bun run dev                                  # in another terminal
 *   bun scripts/load-local.ts                    # POST /api/meta, 20 x 5s
 *   bun scripts/load-local.ts --path /nodeinfo/2.1 --method GET
 *   bun scripts/load-local.ts --path /api/notes/timeline --token "$TOKEN"
 *
 * The numbers are local (Vite + Miniflare + one isolate), so use them for
 * before/after comparisons on the same machine, not as production capacity.
 * `bunx autocannon` is a better tool for sustained throughput; this script is
 * dependency-free and understands Misskey's `i` body token.
 */

interface LoadOptions {
  url: string;
  endpoint: string;
  method: string;
  body: Record<string, unknown>;
  headers: Array<[string, string]>;
  concurrency: number;
  durationMs: number;
  warmup: number;
  token: string | undefined;
}

const args = process.argv.slice(2);

function flag(name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(flag(name) ?? fallback);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function headersFromArgs(): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--header") continue;
    const raw = args[i + 1];
    if (raw == null) throw new Error("--header needs name: value");
    const separator = raw.indexOf(":");
    if (separator < 0) throw new Error(`invalid header: ${raw}`);
    out.push([raw.slice(0, separator).trim(), raw.slice(separator + 1).trim()]);
  }
  return out;
}

function parseBody(raw: string | undefined): Record<string, unknown> {
  if (raw == null) return {};
  const value: unknown = JSON.parse(raw);
  if (typeof value !== "object" || value == null || Array.isArray(value)) {
    throw new Error("--body must be a JSON object");
  }
  return value as Record<string, unknown>;
}

const options: LoadOptions = {
  url: (flag("--url") ?? "http://localhost:8787").replace(/\/$/, ""),
  endpoint: flag("--path") ?? "/api/meta",
  method: (flag("--method") ?? "POST").toUpperCase(),
  body: parseBody(flag("--body")),
  headers: headersFromArgs(),
  concurrency: positiveInt("--concurrency", 20),
  durationMs: positiveInt("--duration", 5) * 1000,
  warmup: positiveInt("--warmup", 10),
  token: flag("--token"),
};

if (
  options.token != null &&
  options.method !== "GET" &&
  options.method !== "HEAD"
) {
  options.body.i = options.token;
}

function buildRequest(): RequestInit {
  const headers = new Headers(options.headers);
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

async function hit(): Promise<{ ms: number; status: number }> {
  const started = performance.now();
  try {
    const response = await fetch(
      `${options.url}${options.endpoint}`,
      buildRequest(),
    );
    await response.arrayBuffer();
    return { ms: performance.now() - started, status: response.status };
  } catch {
    return { ms: performance.now() - started, status: 0 };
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

async function main(): Promise<void> {
  for (let i = 0; i < options.warmup; i++) await hit();

  const latencies: number[] = [];
  const statuses = new Map<number, number>();
  const deadline = performance.now() + options.durationMs;
  const started = performance.now();

  async function worker(): Promise<void> {
    while (performance.now() < deadline) {
      const result = await hit();
      latencies.push(result.ms);
      statuses.set(result.status, (statuses.get(result.status) ?? 0) + 1);
    }
  }

  await Promise.all(
    Array.from({ length: options.concurrency }, () => worker()),
  );
  const elapsed = (performance.now() - started) / 1000;
  latencies.sort((a, b) => a - b);

  const errors = [...statuses.entries()]
    .filter(([status]) => status === 0 || status >= 400)
    .reduce((sum, [, count]) => sum + count, 0);
  const total = latencies.length;
  const average =
    total === 0 ? 0 : latencies.reduce((sum, value) => sum + value, 0) / total;

  console.log(
    `${options.method} ${options.endpoint}  ${options.concurrency} connections, ${elapsed.toFixed(2)}s`,
  );
  console.log(`requests: ${total}  (${(total / elapsed).toFixed(1)} req/s)`);
  console.log(`errors:   ${errors}`);
  console.log(
    `latency:  avg ${average.toFixed(1)}ms  p50 ${percentile(latencies, 50).toFixed(1)}ms  p90 ${percentile(latencies, 90).toFixed(1)}ms  p99 ${percentile(latencies, 99).toFixed(1)}ms  max ${(latencies.at(-1) ?? 0).toFixed(1)}ms`,
  );

  const statusLine = [...statuses.entries()]
    .sort(([a], [b]) => a - b)
    .map(([status, count]) => `${status || "network"}=${count}`)
    .join(" ");
  console.log(`status:   ${statusLine}`);
  console.log(
    "note: local numbers include Vite dev, one isolate, and local SQLite; compare runs on the same machine only.",
  );
}

await main();

export {};
