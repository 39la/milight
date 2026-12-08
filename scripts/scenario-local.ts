/**
 * Critical-loop scenario for `cf dev`.
 *
 *   bun run dev
 *   bun scripts/scenario-local.ts --iterations 10
 *   bun scripts/scenario-local.ts --iterations 10 --profile
 *
 * Each iteration exercises the paths that matter most:
 * signup -> post -> timeline -> show -> favourite -> renote -> reaction ->
 * cleanup. Latency is per step; `--profile` also records a CPU profile of the
 * Worker isolate through the inspector.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { createActorKeyJwks } from "../test/helpers/actor-keys.ts";
import {
  createTestPasskey,
  registrationResponse,
} from "../test/helpers/webauthn.ts";

interface StepResult {
  step: string;
  ms: number;
  status: number;
}

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const url = (flag("--url") ?? "http://localhost:8787").replace(/\/$/, "");
const origin = new URL(url).origin;
const rpId = new URL(url).hostname;
const iterations = Number(flag("--iterations") ?? 10);
const profile = args.includes("--profile");
const outDir = flag("--out") ?? ".saqula/metrics";
const headers = new Headers();
for (let i = 0; i < args.length; i++) {
  if (args[i] !== "--header") continue;
  const raw = args[i + 1];
  if (raw == null) throw new Error("--header needs name: value");
  const separator = raw.indexOf(":");
  if (separator < 0) throw new Error(`invalid header: ${raw}`);
  headers.set(raw.slice(0, separator).trim(), raw.slice(separator + 1).trim());
}
// Access-protected environments: read the service token from the environment
// so it never appears in the command line or shell history.
const accessId = process.env.ACCESS_CLIENT_ID;
const accessSecret = process.env.ACCESS_CLIENT_SECRET;
if (accessId != null && accessSecret != null) {
  headers.set("CF-Access-Client-Id", accessId);
  headers.set("CF-Access-Client-Secret", accessSecret);
}
if (!Number.isInteger(iterations) || iterations < 1) {
  throw new Error("--iterations must be a positive integer");
}

interface JsonResponse {
  status: number;
  body: Record<string, unknown>;
}

async function post(
  pathname: string,
  body: Record<string, unknown>,
): Promise<JsonResponse> {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  const response = await fetch(`${url}${pathname}`, {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = {};
  try {
    parsed = text === "" ? {} : JSON.parse(text);
  } catch {
    parsed = { raw: text };
  }
  return {
    status: response.status,
    body:
      typeof parsed === "object" && parsed != null
        ? (parsed as Record<string, unknown>)
        : { value: parsed },
  };
}

async function timed(
  results: StepResult[],
  step: string,
  run: () => Promise<JsonResponse>,
): Promise<JsonResponse> {
  const started = performance.now();
  const response = await run();
  results.push({
    step,
    ms: performance.now() - started,
    status: response.status,
  });
  return response;
}

function bodyId(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "object" || value == null) {
    throw new Error(`missing ${key} in response: ${JSON.stringify(body)}`);
  }
  const id = (value as Record<string, unknown>).id;
  if (typeof id !== "string") throw new Error(`missing ${key}.id`);
  return id;
}

async function runIteration(
  runId: string,
  index: number,
  results: StepResult[],
): Promise<void> {
  const username = `loop_${runId}_${index}`;
  const passkey = await createTestPasskey(rpId);
  const keys = await createActorKeyJwks();

  const optionsResponse = await timed(results, "signup-options", () =>
    post("/login/register/options", { username, name: username }),
  );
  if (optionsResponse.status !== 200) {
    throw new Error(
      `signup options failed: ${JSON.stringify(optionsResponse.body)}`,
    );
  }
  const options = optionsResponse.body.options as { challenge: string };
  const registration = await registrationResponse(passkey, {
    challenge: options.challenge,
    origin,
  });
  const signup = await timed(results, "signup", () =>
    post("/login/register/verify", {
      id: optionsResponse.body.id,
      response: registration,
      name: username,
      keys,
    }),
  );
  if (signup.status !== 200) {
    throw new Error(`signup failed: ${JSON.stringify(signup.body)}`);
  }
  const token = signup.body.token;
  if (typeof token !== "string") throw new Error("signup returned no token");

  const created = await timed(results, "post", () =>
    post("/api/notes/create", {
      i: token,
      text: `loop ${runId}/${index}`,
    }),
  );
  const noteId = bodyId(created.body, "createdNote");

  await timed(results, "timeline", () =>
    post("/api/notes/timeline", { i: token, limit: 20 }),
  );
  await timed(results, "show", () => post("/api/notes/show", { noteId }));

  await timed(results, "favourite", () =>
    post("/api/notes/favorites/create", { i: token, noteId }),
  );
  await timed(results, "reaction", () =>
    post("/api/notes/reactions/create", {
      i: token,
      noteId,
      reaction: "👍",
    }),
  );
  await timed(results, "renote", () =>
    post("/api/notes/create", { i: token, renoteId: noteId }),
  );

  await timed(results, "favourite-delete", () =>
    post("/api/notes/favorites/delete", { i: token, noteId }),
  );
  await timed(results, "reaction-delete", () =>
    post("/api/notes/reactions/delete", { i: token, noteId }),
  );
  await timed(results, "renote-delete", () =>
    post("/api/notes/unrenote", { i: token, noteId }),
  );
  await timed(results, "post-delete", () =>
    post("/api/notes/delete", { i: token, noteId }),
  );
}

interface WebSocketLike {
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
  send(data: string): void;
  close(): void;
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

interface CpuProfile {
  nodes: Array<{
    id: number;
    callFrame: { functionName?: string; url?: string };
  }>;
  samples: number[];
  timeDeltas: number[];
}

async function startProfiler(): Promise<{
  stop: () => Promise<CpuProfile>;
  close: () => void;
}> {
  const targets = (await (
    await fetch("http://127.0.0.1:9229/json")
  ).json()) as Array<{ webSocketDebuggerUrl?: string }>;
  const socket = targets[0]?.webSocketDebuggerUrl;
  if (socket == null) throw new Error("no inspector target");
  const WebSocketCtor = (
    globalThis as unknown as { WebSocket: new (url: string) => WebSocketLike }
  ).WebSocket;
  const ws = new WebSocketCtor(socket);
  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();

  const call = (method: string): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method }));
    });

  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as CdpMessage;
    if (message.id == null) return;
    const waiter = pending.get(message.id);
    if (waiter == null) return;
    pending.delete(message.id);
    if (message.error != null) {
      waiter.reject(new Error(JSON.stringify(message.error)));
    } else {
      waiter.resolve(message.result);
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("inspector error")));
  });

  await call("Runtime.enable");
  await call("Debugger.enable");
  await call("Profiler.enable");
  await call("Profiler.start");

  return {
    stop: async () => {
      const result = (await call("Profiler.stop")) as { profile: CpuProfile };
      return result.profile;
    },
    close: () => ws.close(),
  };
}

function summarizeProfile(profile: CpuProfile): void {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const self = new Map<number, number>();
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i]!;
    self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0));
  }
  const total = profile.timeDeltas.reduce((sum, value) => sum + value, 0);
  const rows = [...self.entries()]
    .map(([id, time]) => {
      const frame = nodes.get(id)?.callFrame ?? {};
      return {
        time,
        name: frame.functionName || "(anonymous)",
        url: (frame.url ?? "").replace(/^file:\/\/\/bundle.*\/(assets\/)?/, ""),
      };
    })
    .sort((a, b) => b.time - a.time)
    .slice(0, 20);
  console.log(`\nprofile sampled: ${(total / 1000).toFixed(1)}ms`);
  for (const row of rows) {
    console.log(`${(row.time / 1000).toFixed(2)}ms  ${row.name}  ${row.url}`);
  }
}

function summarize(results: StepResult[]): void {
  const byStep = new Map<string, number[]>();
  for (const result of results) {
    const list = byStep.get(result.step) ?? [];
    list.push(result.ms);
    byStep.set(result.step, list);
  }
  console.log(
    `\n${"step".padEnd(18)} ${"n".padStart(4)} ${"avg".padStart(8)} ${"p50".padStart(8)} ${"p99".padStart(8)} ${"max".padStart(8)}`,
  );
  for (const [step, values] of byStep) {
    values.sort((a, b) => a - b);
    const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
    const p50 = values[Math.floor(values.length * 0.5)] ?? 0;
    const p99 = values[Math.max(0, Math.ceil(values.length * 0.99) - 1)] ?? 0;
    console.log(
      `${step.padEnd(18)} ${String(values.length).padStart(4)} ${avg.toFixed(1).padStart(8)} ${p50.toFixed(1).padStart(8)} ${p99.toFixed(1).padStart(8)} ${(values.at(-1) ?? 0).toFixed(1).padStart(8)}`,
    );
  }
  const failed = results.filter((result) => result.status >= 400);
  if (failed.length > 0) {
    console.log(`\nfailures: ${failed.length}`);
    for (const result of failed.slice(0, 5)) {
      console.log(`  ${result.step}: ${result.status}`);
    }
  }
}

async function main(): Promise<void> {
  const runId = Date.now().toString(36);
  // Warm up the dev server and the isolate before sampling.
  for (const pathname of [
    "/health",
    "/nodeinfo/2.0",
    "/.well-known/host-meta",
  ]) {
    await fetch(`${url}${pathname}`, { headers }).then((response) =>
      response.arrayBuffer(),
    );
  }

  await mkdir(outDir, { recursive: true });
  const profiler = profile ? await startProfiler() : null;
  const results: StepResult[] = [];
  try {
    for (let i = 0; i < iterations; i++) {
      await runIteration(runId, i, results);
    }
  } finally {
    if (profiler != null) {
      const cpu = await profiler.stop();
      profiler.close();
      const file = path.join(outDir, "scenario-cpu.cpuprofile");
      await writeFile(file, JSON.stringify(cpu));
      summarizeProfile(cpu);
      console.log(`cpu profile: ${file}`);
    }
  }
  summarize(results);
}

await main();
