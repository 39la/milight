/*
 * Pinned Misskey static client: fetch, patch, build, assemble, and serve it on
 * the same origin as the FedifaaS Worker.
 *
 *   bun scripts/misskey-client.ts                # build if needed, then serve
 *   bun scripts/misskey-client.ts --fetch        # re-fetch the pinned commit
 *   bun scripts/misskey-client.ts --no-fetch     # never touch the network
 *   bun scripts/misskey-client.ts --build        # force a frontend rebuild
 *   bun scripts/misskey-client.ts --package      # assemble only
 *   bun scripts/misskey-client.ts --package --out <dir>
 *   bun scripts/misskey-client.ts --no-worker    # use a running Worker
 *   bun scripts/misskey-client.ts --no-emoji     # skip emoji assets
 *
 * Settings live in frontend/client.json. Source stays in .saqula/misskey/<commit>.
 * MISSKEY_DIR is an escape hatch for an existing checkout.
 */

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  cp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createReadStream } from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

interface ClientConfig {
  siteName?: string;
  version?: string;
  languages?: string[];
  instanceUrl?: string;
  description?: string;
  themeColor?: string;
  backgroundColor?: string;
  noindex?: boolean;
  manifest?: {
    shortName?: string;
    name?: string;
    shareTarget?: boolean;
  };
  features?: Record<string, boolean>;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const args = new Set(process.argv.slice(2));
const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const has = (name: string) => args.has(name);

const lock = JSON.parse(
  await readFile(path.join(root, "frontend/misskey/lock.json"), "utf8"),
);
const cfg: ClientConfig = JSON.parse(
  await readFile(path.join(root, "frontend/client.json"), "utf8"),
);
const patchesDir = path.join(root, "frontend/misskey/patches");
const overlayDir = path.join(root, "frontend/misskey/overlay");
const misskeyDir = process.env.MISSKEY_DIR
  ? path.resolve(process.env.MISSKEY_DIR)
  : path.join(root, ".saqula/misskey", lock.commit);
const outDir = path.resolve(
  flag("--out") ??
    process.env.MISSKEY_CLIENT_OUT ??
    path.join(root, ".saqula/misskey-client"),
);
const clientPort = Number(process.env.MISSKEY_CLIENT_PORT ?? 8080);
const workerPort = Number(process.env.MISSKEY_WORKER_PORT ?? 8787);
const clientOrigin = `http://localhost:${clientPort}`;
const workerOrigin = `http://localhost:${workerPort}`;
const packageMode = has("--package") || has("--assemble-only");
const viteDir = path.join(misskeyDir, "built/_frontend_vite_");
const distDir = path.join(misskeyDir, "built/_frontend_dist_");
const swDir = path.join(misskeyDir, "built/_sw_dist_");
const patchMarker = path.join(misskeyDir, ".fedifaas-patches");

const log = (m: string) => console.log(`[misskey-client] ${m}`);
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );
const readJson = async (p: string) => JSON.parse(await readFile(p, "utf8"));
const copyDir = (a: string, b: string) => cp(a, b, { recursive: true });

function run(command: string, argv: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    log(`running ${command} ${argv.join(" ")}`);
    const child = spawn(command, argv, { cwd, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`${command} exited with ${code}`)),
    );
  });
}

function capture(
  command: string,
  argv: string[],
  cwd: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const child = spawn(command, argv, { cwd });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.on("error", () => resolve(null));
    child.on("close", (code) => resolve(code === 0 ? output.trim() : null));
  });
}

async function patchFiles(): Promise<string[]> {
  if (!(await exists(patchesDir))) return [];
  return (await readdir(patchesDir))
    .filter((file) => file.endsWith(".patch"))
    .sort()
    .map((file) => path.join(patchesDir, file));
}

/** Fingerprint of the applied patch set, stored inside the checkout. */
async function patchFingerprint(): Promise<string> {
  const hash = createHash("sha256");
  for (const file of await patchFiles()) {
    hash.update(path.basename(file));
    hash.update(await readFile(file));
  }
  return hash.digest("hex");
}

/** Existing MISSKEY_DIR, or the pinned commit in .saqula. */
async function ensureSource(): Promise<void> {
  if (process.env.MISSKEY_DIR) {
    if (!(await exists(path.join(misskeyDir, "package.json")))) {
      throw new Error(`MISSKEY_DIR is not a Misskey checkout: ${misskeyDir}`);
    }
    log(`using external Misskey checkout ${misskeyDir}`);
    return;
  }

  const fingerprint = await patchFingerprint();
  const head = await capture("git", ["rev-parse", "HEAD"], misskeyDir);
  if (!has("--fetch") && head === lock.commit) {
    const applied = await readFile(patchMarker, "utf8").catch(() => null);
    if (applied === fingerprint) {
      log(`reusing Misskey ${lock.version} (${lock.commit.slice(0, 10)})`);
      if (!(await exists(path.join(misskeyDir, "node_modules")))) {
        await run("pnpm", ["install", "--no-frozen-lockfile"], misskeyDir);
      }
      return;
    }
    log("Misskey patches changed; refetching the pinned source");
  }
  if (has("--no-fetch")) {
    throw new Error(
      `Misskey source at ${misskeyDir} is missing or stale; run with --fetch`,
    );
  }

  log(`fetching ${lock.repository} @ ${lock.commit} (${lock.version})`);
  await rm(misskeyDir, { recursive: true, force: true });
  await mkdir(misskeyDir, { recursive: true });
  await run("git", ["init", "-q"], misskeyDir);
  await run("git", ["remote", "add", "origin", lock.repository], misskeyDir);
  await run(
    "git",
    ["fetch", "--depth", "1", "origin", lock.commit],
    misskeyDir,
  );
  await run("git", ["checkout", "--detach", "FETCH_HEAD"], misskeyDir);
  for (const patch of await patchFiles()) {
    await run("git", ["apply", "--check", patch], misskeyDir);
    await run("git", ["apply", patch], misskeyDir);
  }
  if (await exists(overlayDir)) {
    log("copying local overlay");
    await cp(overlayDir, misskeyDir, { recursive: true, force: true });
  }
  await writeFile(patchMarker, fingerprint);
  await run("pnpm", ["install", "--no-frozen-lockfile"], misskeyDir);
}

async function buildFrontend(): Promise<void> {
  if (!(await exists(path.join(misskeyDir, "package.json")))) {
    throw new Error(`Misskey checkout not found: ${misskeyDir}`);
  }
  await run("pnpm", ["--filter", "frontend...", "build"], misskeyDir);
  await run("pnpm", ["--filter", "sw...", "build"], misskeyDir);
}

function collectViteAssets(
  manifest: Record<
    string,
    { file: string; isEntry?: boolean; css?: string[]; imports?: string[] }
  >,
) {
  const entry = Object.values(manifest).find((chunk) => chunk.isEntry);
  if (entry == null) throw new Error("entry chunk not found in manifest.json");
  const seen = new Set<string>();
  const css = new Set(entry.css ?? []);
  const preloads = new Set<string>();
  const walk = (imports: string[] | undefined, recursive = false) => {
    for (const id of imports ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const chunk = manifest[id];
      if (chunk == null) continue;
      for (const file of chunk.css ?? []) css.add(file);
      walk(chunk.imports, true);
      if (!recursive) preloads.add(chunk.file);
    }
  };
  walk(entry.imports);
  return { entry: entry.file, css: [...css], preloads: [...preloads] };
}

async function supportedLanguages(): Promise<string[]> {
  const { languages } = await import(
    pathToFileURL(path.join(misskeyDir, "packages/i18n/built/const.js")).href
  );
  return [...languages];
}

async function copyVite(
  languages: string[],
  supported: string[],
): Promise<void> {
  const keep = new Set(languages);
  const supportedSet = new Set(supported);
  await mkdir(path.join(outDir, "vite"), { recursive: true });
  for (const entry of await readdir(viteDir, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      supportedSet.has(entry.name) &&
      !keep.has(entry.name)
    )
      continue;
    await cp(
      path.join(viteDir, entry.name),
      path.join(outDir, "vite", entry.name),
      { recursive: true },
    );
  }
}

function indexTemplate(template: string, vars: Record<string, string>): string {
  return Object.entries(vars).reduce(
    (html, [key, value]) => html.replaceAll(`%%${key}%%`, value),
    template,
  );
}

function renderManifest(version: string, siteName: string): string {
  const m = cfg.manifest ?? {};
  return JSON.stringify({
    short_name: m.shortName ?? siteName,
    name: m.name ?? siteName,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: cfg.backgroundColor ?? "#313a42",
    theme_color: cfg.themeColor ?? "#86b300",
    icons: [
      {
        src: "/static-assets/icons/192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/static-assets/icons/512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/static-assets/splash.png",
        sizes: "300x300",
        type: "image/png",
        purpose: "any",
      },
    ],
    ...(m.shareTarget === false
      ? {}
      : {
          share_target: {
            action: "/share/",
            method: "GET",
            enctype: "application/x-www-form-urlencoded",
            params: { title: "title", text: "text", url: "url" },
          },
        }),
    misskeyClient: { version },
  });
}

async function assemble(): Promise<void> {
  const manifestPath = path.join(viteDir, "manifest.json");
  if (!(await exists(manifestPath))) {
    throw new Error(
      `frontend build not found: ${manifestPath}\nRun with --build.`,
    );
  }
  const manifest = await readJson(manifestPath);
  const assets = collectViteAssets(manifest);
  const supported = await supportedLanguages();
  const languages = cfg.languages ?? supported;
  for (const lang of languages) {
    if (!supported.includes(lang)) {
      throw new Error(
        `frontend/client.json lists unsupported language "${lang}"`,
      );
    }
  }
  const pkg = await readJson(path.join(misskeyDir, "package.json"));
  const version = cfg.version ?? pkg.version;
  const siteName = cfg.siteName ?? process.env.INSTANCE_NAME ?? "FedifaaS";

  log(`assembling ${outDir}`);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
  await Promise.all([
    copyVite(languages, supported),
    copyDir(path.join(distDir, "locales"), path.join(outDir, "assets/locales")),
    copyDir(
      path.join(misskeyDir, "packages/frontend/assets"),
      path.join(outDir, "client-assets"),
    ),
    copyDir(
      path.join(misskeyDir, "packages/backend/assets"),
      path.join(outDir, "static-assets"),
    ),
  ]);
  const backendAssets = path.join(misskeyDir, "packages/backend/assets");
  await Promise.all([
    copyFile(
      path.join(backendAssets, "favicon.ico"),
      path.join(outDir, "favicon.ico"),
    ),
    copyFile(
      path.join(backendAssets, "apple-touch-icon.png"),
      path.join(outDir, "apple-touch-icon.png"),
    ),
  ]);
  if (await exists(path.join(swDir, "sw.js"))) {
    await copyFile(path.join(swDir, "sw.js"), path.join(outDir, "sw.js"));
  }
  if (!has("--no-emoji")) {
    const emoji = path.join(
      misskeyDir,
      "packages/backend/node_modules/@misskey-dev/emoji-assets/built",
    );
    if (await exists(emoji)) {
      await Promise.all([
        copyDir(path.join(emoji, "twemoji"), path.join(outDir, "twemoji")),
        copyDir(
          path.join(emoji, "fluent-emoji"),
          path.join(outDir, "fluent-emoji"),
        ),
      ]);
    } else {
      log("emoji assets not found; skipping");
    }
  }

  const template = await readFile(
    path.join(here, "misskey-client/index.html"),
    "utf8",
  );
  const html = indexTemplate(template, {
    STYLESHEETS: assets.css
      .map((href) => `\t\t<link rel="stylesheet" href="/vite/${href}" />`)
      .join("\n"),
    MODULEPRELOADS: assets.preloads
      .map((file) => `\t\t<link rel="modulepreload" href="/vite/${file}" />`)
      .join("\n"),
    SITE_NAME: siteName,
    INSTANCE_URL: cfg.instanceUrl ?? "",
    DESCRIPTION: cfg.description ?? "",
    THEME_COLOR: cfg.themeColor ?? "#86b300",
    BACKGROUND_COLOR: cfg.backgroundColor ?? "#313a42",
    NOINDEX:
      cfg.noindex === false
        ? ""
        : '<meta name="robots" content="noindex, nofollow" />',
    CLIENT_CONFIG: JSON.stringify({
      features: cfg.features ?? {},
      siteName,
      version,
    }),
    VERSION: version,
    CLIENT_ENTRY: JSON.stringify(assets.entry),
    LANGS: JSON.stringify(languages),
  });
  await Promise.all([
    writeFile(path.join(outDir, "index.html"), html),
    writeFile(
      path.join(outDir, "manifest.json"),
      renderManifest(version, siteName),
    ),
  ]);
  log(`assembled entry=${assets.entry}`);
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
};

const PROXY = [
  "/api",
  "/streaming",
  "/miauth",
  "/login",
  "/oauth",
  "/.well-known",
  "/nodeinfo",
  "/users",
  "/inbox",
  "/health",
  "/admin",
  "/url",
  "/emoji",
  "/files",
];
const NON_SPA = [
  ...PROXY,
  "/twemoji",
  "/fluent-emoji",
  "/static-assets",
  "/assets",
  "/client-assets",
  "/vite",
];
const under = (pathname: string, prefixes: string[]) =>
  prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));

function send(
  res: http.ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
) {
  res.writeHead(status, {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    ...headers,
  });
  res.end(body);
}

async function sendFile(
  res: http.ServerResponse,
  filePath: string,
  immutable: boolean,
) {
  const info = await stat(filePath);
  res.writeHead(200, {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Content-Type":
      MIME[path.extname(filePath).toLowerCase()] ?? "application/octet-stream",
    "Content-Length": String(info.size),
    "Cache-Control": immutable
      ? "public, max-age=31536000, immutable"
      : "no-cache",
  });
  if (res.req.method === "HEAD") res.end();
  else createReadStream(filePath).pipe(res);
}

function proxy(req: http.IncomingMessage, res: http.ServerResponse) {
  const target = new URL(req.url ?? "/", workerOrigin);
  const headers = { ...req.headers, host: target.host };
  delete headers.origin;
  delete headers.referer;
  const client = target.protocol === "https:" ? https : http;
  const upstream = client.request(
    target,
    { method: req.method, headers },
    (response) => {
      const responseHeaders = { ...response.headers };
      delete responseHeaders["access-control-allow-origin"];
      res.writeHead(response.statusCode ?? 502, responseHeaders);
      response.pipe(res);
    },
  );
  upstream.on("error", (error) => {
    console.error(`[misskey-client] proxy error ${target.href}`, error.message);
    if (!res.headersSent) send(res, 502, "Bad Gateway");
  });
  req.pipe(upstream);
}

function proxyUpgrade(
  req: http.IncomingMessage,
  socket: net.Socket,
  head: Buffer,
) {
  const target = new URL(req.url ?? "/", workerOrigin);
  const headers = Object.entries(req.headers)
    .filter(([name]) => name.toLowerCase() !== "host")
    .map(
      ([name, value]) =>
        `${name}: ${Array.isArray(value) ? value.join(", ") : value}`,
    )
    .join("\r\n");
  const upstream = net.connect(
    Number(target.port || 443),
    target.hostname,
    () => {
      upstream.write(
        `GET ${target.pathname}${target.search} HTTP/1.1\r\nHost: ${target.host}\r\n${headers}\r\n\r\n`,
      );
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    },
  );
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
}

function createServer() {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", clientOrigin);
      let pathname: string;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return send(res, 400, "Bad Request");
      }
      if (under(pathname, PROXY)) return proxy(req, res);
      if (req.method !== "GET" && req.method !== "HEAD")
        return send(res, 405, "Method Not Allowed");

      const filePath = path.resolve(outDir, pathname.replace(/^\/+/, ""));
      if (filePath !== outDir && !filePath.startsWith(`${outDir}${path.sep}`)) {
        return send(res, 403, "Forbidden");
      }
      try {
        if ((await stat(filePath)).isFile()) {
          return await sendFile(
            res,
            filePath,
            pathname.startsWith("/vite/") || pathname.startsWith("/assets/"),
          );
        }
      } catch {
        // fall through
      }
      if (path.extname(pathname) === "" && !under(pathname, NON_SPA)) {
        return await sendFile(res, path.join(outDir, "index.html"), false);
      }
      send(res, 404, "Not Found");
    } catch (error) {
      console.error("[misskey-client] request failed", error);
      if (!res.headersSent) send(res, 500, "Internal Server Error");
      else res.end();
    }
  });
  server.on("upgrade", (req, socket, head) =>
    proxyUpgrade(req, socket as net.Socket, head),
  );
  return server;
}

function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(port, "localhost");
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

async function waitForWorker(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${workerOrigin}/health`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Worker did not become ready at ${workerOrigin}/health`);
}

async function main(): Promise<void> {
  if (clientPort === workerPort) {
    throw new Error("MISSKEY_CLIENT_PORT and MISSKEY_WORKER_PORT must differ");
  }
  await ensureSource();
  if (has("--build") || !(await exists(path.join(viteDir, "manifest.json")))) {
    await buildFrontend();
  }
  await assemble();
  if (packageMode) {
    log(`packaged into ${outDir}`);
    return;
  }

  let worker: ReturnType<typeof spawn> | null = null;
  if (!has("--no-worker")) {
    if (await portInUse(workerPort)) {
      throw new Error(`port ${workerPort} is in use; pass --no-worker`);
    }
    log(
      `starting Worker on ${workerOrigin} with INSTANCE_ORIGIN=${clientOrigin}`,
    );
    worker = spawn("bun", ["run", "dev"], {
      cwd: root,
      stdio: "inherit",
      env: {
        ...process.env,
        PORT: String(workerPort),
        INSTANCE_ORIGIN: clientOrigin,
      },
    });
    await waitForWorker();
  }

  const server = createServer();
  await new Promise<void>((resolve) =>
    server.listen(clientPort, "localhost", resolve),
  );
  log(`open ${clientOrigin}/`);
  log(`proxy ${workerOrigin} for /api, /miauth, /login, /streaming, ...`);

  const shutdown = () => {
    server.close();
    worker?.kill("SIGTERM");
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(`[misskey-client] ${error.message}`);
  process.exit(1);
});
