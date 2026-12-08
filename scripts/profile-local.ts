/**
 * Local CPU / heap profiler for `cf dev`.
 *
 *   bun run dev                                  # in another terminal
 *   bun scripts/profile-local.ts                 # CPU profile of /api/meta
 *   bun scripts/profile-local.ts --heap          # also write a heap snapshot
 *   bun scripts/profile-local.ts --path /api/notes/timeline --requests 500
 *
 * `cf dev` exposes the Worker isolate through the V8 inspector (9229 by
 * default). This script talks CDP directly, so it needs no extra dependency:
 * Bun and Node 22+ both provide a global WebSocket.
 *
 * `Runtime.enable` and `Debugger.enable` must be called before `Profiler.start`;
 * otherwise the inspector never answers the start request.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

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

interface InspectorTarget {
  webSocketDebuggerUrl?: string;
  title?: string;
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

interface ProfileOptions {
  url: string;
  inspector: string | undefined;
  endpoint: string;
  method: string;
  body: string;
  requests: number;
  warmup: number;
  heap: boolean;
  outDir: string;
}

const args = process.argv.slice(2);

function flag(name: string): string | undefined {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function has(name: string): boolean {
  return args.includes(name);
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(flag(name) ?? fallback);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer`);
  }
  return value;
}

const options: ProfileOptions = {
  url: (flag("--url") ?? "http://localhost:8787").replace(/\/$/, ""),
  inspector: flag("--inspector"),
  endpoint: flag("--path") ?? "/api/meta",
  method: flag("--method") ?? "POST",
  body: flag("--body") ?? "{}",
  requests: positiveInt("--requests", 300),
  warmup: positiveInt("--warmup", 20),
  heap: has("--heap"),
  outDir: flag("--out") ?? ".saqula/metrics",
};

async function resolveInspector(
  explicit: string | undefined,
): Promise<{ socket: string; title: string }> {
  if (explicit != null) return { socket: explicit, title: "explicit" };
  const response = await fetch("http://127.0.0.1:9229/json");
  if (!response.ok) {
    throw new Error(
      "inspector is not reachable on 127.0.0.1:9229; start `bun run dev`",
    );
  }
  const targets = (await response.json()) as InspectorTarget[];
  const target = targets[0];
  if (target?.webSocketDebuggerUrl == null) {
    throw new Error("no Worker inspector target found");
  }
  return {
    socket: target.webSocketDebuggerUrl,
    title: target.title ?? "worker",
  };
}

async function connect(socket: string): Promise<{
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  on: (
    method: string,
    listener: (params: Record<string, unknown>) => void,
  ) => void;
  close: () => void;
}> {
  const WebSocketCtor = (
    globalThis as unknown as { WebSocket: new (url: string) => WebSocketLike }
  ).WebSocket;
  if (WebSocketCtor == null) {
    throw new Error("this runtime has no global WebSocket");
  }

  const ws = new WebSocketCtor(socket);
  let nextId = 0;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  const listeners = new Map<
    string,
    Array<(params: Record<string, unknown>) => void>
  >();

  const call = (
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<unknown> => {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`inspector timeout: ${method}`));
      }, 30_000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const on = (
    method: string,
    listener: (params: Record<string, unknown>) => void,
  ) => {
    const list = listeners.get(method) ?? [];
    list.push(listener);
    listeners.set(method, list);
  };

  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as CdpMessage;
    if (message.id != null) {
      const waiter = pending.get(message.id);
      if (waiter == null) return;
      pending.delete(message.id);
      clearTimeout(waiter.timer);
      if (message.error != null) {
        waiter.reject(new Error(JSON.stringify(message.error)));
      } else {
        waiter.resolve(message.result);
      }
      return;
    }
    if (message.method == null) return;
    for (const listener of listeners.get(message.method) ?? []) {
      listener(message.params ?? {});
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", resolve);
    ws.addEventListener("error", () => reject(new Error("inspector error")));
    setTimeout(() => reject(new Error("inspector open timeout")), 5_000);
  });

  return { call, on, close: () => ws.close() };
}

async function request(base: string, options: ProfileOptions): Promise<void> {
  const headers = new Headers();
  if (options.method !== "GET" && options.method !== "HEAD") {
    headers.set("content-type", "application/json");
  }
  await fetch(`${base}${options.endpoint}`, {
    method: options.method,
    headers,
    body:
      options.method === "GET" || options.method === "HEAD"
        ? undefined
        : options.body,
  }).then((response) => response.arrayBuffer());
}

function summarize(profile: CpuProfile, requests: number): void {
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

  console.log(`requests: ${requests}`);
  console.log(`sampled: ${(total / 1000).toFixed(1)}ms`);
  for (const row of rows) {
    console.log(`${(row.time / 1000).toFixed(2)}ms  ${row.name}  ${row.url}`);
  }
}

async function main(): Promise<void> {
  await mkdir(options.outDir, { recursive: true });
  const { socket, title } = await resolveInspector(options.inspector);
  console.log(`inspector: ${title}`);
  const { call, on, close } = await connect(socket);

  try {
    await call("Runtime.enable");
    await call("Debugger.enable");

    for (let i = 0; i < options.warmup; i++) {
      await request(options.url, options);
    }

    await call("Profiler.enable");
    await call("Profiler.setSamplingInterval", { interval: 100 });
    await call("Profiler.start");
    for (let i = 0; i < options.requests; i++) {
      await request(options.url, options);
    }
    const result = (await call("Profiler.stop")) as { profile: CpuProfile };
    const cpuPath = path.join(options.outDir, "local-cpu.cpuprofile");
    await writeFile(cpuPath, JSON.stringify(result.profile));
    summarize(result.profile, options.requests);
    console.log(`cpu profile: ${cpuPath}`);

    if (options.heap) {
      const chunks: string[] = [];
      on("HeapProfiler.addHeapSnapshotChunk", (params) => {
        if (typeof params.chunk === "string") chunks.push(params.chunk);
      });
      await call("HeapProfiler.enable");
      await call("HeapProfiler.takeHeapSnapshot", {
        reportProgress: false,
        captureNumericValue: false,
      });
      const heap = chunks.join("");
      const heapPath = path.join(options.outDir, "local.heapsnapshot");
      await writeFile(heapPath, heap);
      console.log(
        `heap snapshot: ${heapPath} (${(heap.length / 1024 / 1024).toFixed(1)} MiB)`,
      );
    }
  } finally {
    close();
  }
}

await main();
