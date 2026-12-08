/*
 * Builds the official Misskey frontend from a pinned commit and serves it on the
 * same origin as the FedifaaS development Worker.
 *
 * Same-origin is the point: Misskey's client is written against relative
 * `/api`, `/miauth`, `/streaming`, and asset URLs, so no frontend patches are
 * needed. This script only generates the static HTML that the Misskey backend
 * would normally render, then runs a tiny reverse proxy in front of the Worker.
 *
 * The pinned source lives outside git in `.saqula/misskey/<commit>`. The
 * client config in `frontend/client.json` selects the supported languages and
 * the runtime feature flags injected into the static HTML as
 * `window.__FEDIFAAS_CLIENT_CONFIG__`, so feature on/off does not need a
 * rebuild. Only the selected language bundles are copied.
 *
 * Usage:
 *   node scripts/misskey-client.mjs              # fetch/build if needed, then serve
 *   node scripts/misskey-client.mjs --fetch      # re-fetch the pinned commit
 *   node scripts/misskey-client.mjs --no-fetch   # never touch the network
 *   node scripts/misskey-client.mjs --build      # force a frontend rebuild
 *   node scripts/misskey-client.mjs --package    # assemble only (for deploy)
 *   node scripts/misskey-client.mjs --package --out <dir>
 *   node scripts/misskey-client.mjs --no-worker  # use an already-running Worker
 *   node scripts/misskey-client.mjs --no-emoji   # skip twemoji/fluent-emoji
 *
 * Environment:
 *   MISSKEY_DIR          use an existing checkout instead of fetching
 *   MISSKEY_CLIENT_PORT  browser origin (default: 8080)
 *   MISSKEY_WORKER_PORT  Worker origin (default: 8787)
 *   MISSKEY_CLIENT_OUT   output directory (default: .saqula/misskey-client)
 *   MISSKEY_CLIENT_SITE_NAME  instance name in the static HTML (default:
 *                             INSTANCE_NAME or FedifaaS)
 *
 * The Worker must treat the browser origin as canonical for WebAuthn. This
 * script starts it with PORT=$MISSKEY_WORKER_PORT and
 * INSTANCE_ORIGIN=http://localhost:$MISSKEY_CLIENT_PORT.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(import.meta.dirname, "..");
const lockPath = path.join(repoRoot, "frontend/misskey/lock.json");
const clientConfigPath = path.join(repoRoot, "frontend/client.json");
const patchesDir = path.join(repoRoot, "frontend/misskey/patches");
const overlayDir = path.join(repoRoot, "frontend/misskey/overlay");
const cacheRoot = path.join(repoRoot, ".saqula/misskey");
const lock = JSON.parse(await fsp.readFile(lockPath, "utf8"));
const clientConfig = JSON.parse(await fsp.readFile(clientConfigPath, "utf8"));
const features = clientConfig.features ?? {};

// `MISSKEY_DIR` is an escape hatch for developers who already have a checkout
// (for example ../milight). When unset, the pinned official commit is fetched
// into `.saqula/misskey/<commit>` and kept out of git.
const externalMisskeyDir = process.env.MISSKEY_DIR;
const misskeyDir = externalMisskeyDir
  ? path.resolve(externalMisskeyDir)
  : path.join(cacheRoot, lock.commit);

const clientPort = Number(process.env.MISSKEY_CLIENT_PORT ?? 8080);
const workerPort = Number(process.env.MISSKEY_WORKER_PORT ?? 8787);
const clientOrigin = `http://localhost:${clientPort}`;
const workerOrigin = `http://localhost:${workerPort}`;

const args = new Set(process.argv.slice(2));
const forceBuild = args.has("--build");
const forceFetch = args.has("--fetch");
const noFetch = args.has("--no-fetch");
const noWorker = args.has("--no-worker");
const includeEmoji = !args.has("--no-emoji");

const outIndex = process.argv.indexOf("--out");
const outArg = outIndex === -1 ? undefined : process.argv[outIndex + 1];
if (outIndex !== -1 && outArg == null) {
  throw new Error("--out requires a directory");
}
const packageMode = args.has("--package");
const assembleOnly = packageMode || args.has("--assemble-only");

const outDir = path.resolve(
  outArg ??
    process.env.MISSKEY_CLIENT_OUT ??
    path.join(repoRoot, ".saqula/misskey-client"),
);

const frontendViteDir = path.join(misskeyDir, "built/_frontend_vite_");
const frontendDistDir = path.join(misskeyDir, "built/_frontend_dist_");
const swDistDir = path.join(misskeyDir, "built/_sw_dist_");
const templatePath = path.join(
  import.meta.dirname,
  "misskey-client/index.html",
);

function log(message) {
  console.log(`[misskey-client] ${message}`);
}

async function exists(file) {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

async function copyDirectory(src, dest) {
  if (!(await exists(src))) {
    throw new Error(`required directory not found: ${src}`);
  }
  await fsp.cp(src, dest, { recursive: true });
}

/**
 * Copies the Vite output, keeping only the locale directories that the client
 * is configured to support. Misskey emits a full chunk graph per language, so
 * unselected locales are the bulk of the file count.
 */
async function copyViteOutput(sourceDir, destDir, languages, supported) {
  if (!(await exists(sourceDir))) {
    throw new Error(`required directory not found: ${sourceDir}`);
  }
  const supportedSet = new Set(supported);
  const keep = new Set(languages);
  await fsp.mkdir(destDir, { recursive: true });
  for (const entry of await fsp.readdir(sourceDir, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      supportedSet.has(entry.name) &&
      !keep.has(entry.name)
    ) {
      continue;
    }
    await fsp.cp(
      path.join(sourceDir, entry.name),
      path.join(destDir, entry.name),
      { recursive: true },
    );
  }
}

function run(command, commandArgs, cwd) {
  return new Promise((resolve, reject) => {
    log(`running ${command} ${commandArgs.join(" ")} (${cwd})`);
    const child = spawn(command, commandArgs, { cwd, stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} exited with ${code}`));
    });
  });
}

function capture(command, commandArgs, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { cwd });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", () => resolve(null));
    child.on("close", (code) => {
      resolve(code === 0 ? output.trim() : null);
    });
  });
}

async function listPatches() {
  if (!(await exists(patchesDir))) return [];
  const files = await fsp.readdir(patchesDir);
  return files
    .filter((file) => file.endsWith(".patch"))
    .sort()
    .map((file) => path.join(patchesDir, file));
}

/**
 * Uses `MISSKEY_DIR` as-is when set; otherwise fetches the pinned official
 * commit into `.saqula/misskey/<commit>`, applies the patches, and installs
 * dependencies. The cache stays local and is never tracked by git.
 */
async function ensureSource() {
  if (externalMisskeyDir) {
    if (!(await exists(path.join(misskeyDir, "package.json")))) {
      throw new Error(`MISSKEY_DIR is not a Misskey checkout: ${misskeyDir}`);
    }
    log(`using external Misskey checkout ${misskeyDir}`);
    return;
  }

  const head = await capture("git", ["rev-parse", "HEAD"], misskeyDir);
  if (!forceFetch && head === lock.commit) {
    log(`reusing Misskey ${lock.version} (${lock.commit.slice(0, 10)})`);
    if (!(await exists(path.join(misskeyDir, "node_modules")))) {
      await run("pnpm", ["install", "--no-frozen-lockfile"], misskeyDir);
    }
    return;
  }
  if (noFetch) {
    throw new Error(
      `Misskey source is not available at ${misskeyDir}; run with --fetch`,
    );
  }

  log(
    `fetching ${lock.repository} @ ${lock.commit} (${lock.version}) into ${misskeyDir}`,
  );
  await fsp.rm(misskeyDir, { recursive: true, force: true });
  await fsp.mkdir(misskeyDir, { recursive: true });
  await run("git", ["init", "-q"], misskeyDir);
  await run("git", ["remote", "add", "origin", lock.repository], misskeyDir);
  await run(
    "git",
    ["fetch", "--depth", "1", "origin", lock.commit],
    misskeyDir,
  );
  await run("git", ["checkout", "--detach", "FETCH_HEAD"], misskeyDir);

  for (const patch of await listPatches()) {
    await run("git", ["apply", "--check", patch], misskeyDir);
    await run("git", ["apply", patch], misskeyDir);
  }
  if (await exists(overlayDir)) {
    log("copying local overlay");
    await fsp.cp(overlayDir, misskeyDir, { recursive: true, force: true });
  }

  await run("pnpm", ["install", "--no-frozen-lockfile"], misskeyDir);
}

async function buildFrontend() {
  if (!(await exists(path.join(misskeyDir, "package.json")))) {
    throw new Error(`Misskey checkout not found: ${misskeyDir}`);
  }
  await run("pnpm", ["--filter", "frontend...", "build"], misskeyDir);
  await run("pnpm", ["--filter", "sw...", "build"], misskeyDir);
}

function collectViteAssetFiles(manifest) {
  // Mirrors HtmlTemplateService.collectViteAssetFiles in the Misskey backend.
  const entryFile = Object.values(manifest).find((chunk) => chunk.isEntry);
  if (!entryFile) throw new Error("entry chunk not found in manifest.json");

  const seenChunkIds = new Set();
  const cssFiles = new Set();
  const modulePreloads = new Set();

  for (const css of entryFile.css ?? []) cssFiles.add(css);

  function collectImports(imports, recursive = false) {
    for (const importId of imports ?? []) {
      if (seenChunkIds.has(importId)) continue;
      seenChunkIds.add(importId);
      const importedChunk = manifest[importId];
      if (!importedChunk) continue;
      for (const css of importedChunk.css ?? []) cssFiles.add(css);
      collectImports(importedChunk.imports, true);
      if (!recursive) modulePreloads.add(importedChunk.file);
    }
  }

  collectImports(entryFile.imports);
  return {
    entryJs: entryFile.file,
    css: [...cssFiles],
    modulePreloads: [...modulePreloads],
  };
}

async function loadLanguages() {
  const constPath = path.join(misskeyDir, "packages/i18n/built/const.js");
  const { languages } = await import(pathToFileURL(constPath).href);
  return [...languages];
}

function renderIndexHtml(
  template,
  { stylesheets, modulePreloads, version, entryJs, langs, siteName, features },
) {
  const styleTags = stylesheets
    .map((href) => `\t\t<link rel="stylesheet" href="/vite/${href}" />`)
    .join("\n");
  const preloadTags = modulePreloads
    .map((file) => `\t\t<link rel="modulepreload" href="/vite/${file}" />`)
    .join("\n");

  return template
    .replace("%%STYLESHEETS%%", styleTags)
    .replace("%%MODULEPRELOADS%%", preloadTags)
    .replaceAll("%%SITE_NAME%%", siteName)
    .replace("%%CLIENT_CONFIG%%", () => JSON.stringify({ features }))
    .replace("%%VERSION%%", version)
    .replace("%%CLIENT_ENTRY%%", JSON.stringify(entryJs))
    .replace("%%LANGS%%", JSON.stringify(langs));
}

function renderManifest(version, siteName) {
  return JSON.stringify(
    {
      short_name: siteName,
      name: siteName,
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: "#313a42",
      theme_color: "#86b300",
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
      share_target: {
        action: "/share/",
        method: "GET",
        enctype: "application/x-www-form-urlencoded",
        params: { title: "title", text: "text", url: "url" },
      },
      misskeyClient: { version },
    },
    null,
    "\t",
  );
}

async function directorySummary(dir) {
  let count = 0;
  let size = 0;
  for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
    const filePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await directorySummary(filePath);
      count += nested.count;
      size += nested.size;
    } else if (entry.isFile()) {
      count += 1;
      size += (await fsp.stat(filePath)).size;
    }
  }
  return { count, size };
}

async function assemble() {
  const manifestPath = path.join(frontendViteDir, "manifest.json");
  if (!(await exists(manifestPath))) {
    throw new Error(
      `frontend build not found: ${manifestPath}\nRun with --build or build ${misskeyDir} first.`,
    );
  }

  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  const viteFiles = collectViteAssetFiles(manifest);
  const supportedLanguages = await loadLanguages();
  const langs = clientConfig.languages ?? supportedLanguages;
  for (const lang of langs) {
    if (!supportedLanguages.includes(lang)) {
      throw new Error(
        `frontend/client.json lists unsupported language "${lang}" (supported: ${supportedLanguages.join(", ")})`,
      );
    }
  }
  const version = JSON.parse(
    await fsp.readFile(path.join(misskeyDir, "package.json"), "utf8"),
  ).version;
  const siteName =
    process.env.MISSKEY_CLIENT_SITE_NAME ??
    process.env.INSTANCE_NAME ??
    "FedifaaS";

  log(`assembling ${outDir}`);
  await fsp.rm(outDir, { recursive: true, force: true });
  await fsp.mkdir(outDir, { recursive: true });

  log("copying Vite assets");
  await copyViteOutput(
    frontendViteDir,
    path.join(outDir, "vite"),
    langs,
    supportedLanguages,
  );

  log("copying locale JSON");
  await copyDirectory(
    path.join(frontendDistDir, "locales"),
    path.join(outDir, "assets/locales"),
  );

  log("copying client assets");
  await copyDirectory(
    path.join(misskeyDir, "packages/frontend/assets"),
    path.join(outDir, "client-assets"),
  );

  log("copying backend assets");
  const backendAssets = path.join(misskeyDir, "packages/backend/assets");
  await copyDirectory(backendAssets, path.join(outDir, "static-assets"));
  await fsp.copyFile(
    path.join(backendAssets, "favicon.ico"),
    path.join(outDir, "favicon.ico"),
  );
  await fsp.copyFile(
    path.join(backendAssets, "apple-touch-icon.png"),
    path.join(outDir, "apple-touch-icon.png"),
  );

  if (await exists(path.join(swDistDir, "sw.js"))) {
    log("copying service worker");
    await fsp.copyFile(
      path.join(swDistDir, "sw.js"),
      path.join(outDir, "sw.js"),
    );
  }

  if (includeEmoji) {
    const emojiDir = path.join(
      misskeyDir,
      "packages/backend/node_modules/@misskey-dev/emoji-assets/built",
    );
    if (await exists(emojiDir)) {
      log("copying emoji assets");
      await copyDirectory(
        path.join(emojiDir, "twemoji"),
        path.join(outDir, "twemoji"),
      );
      await copyDirectory(
        path.join(emojiDir, "fluent-emoji"),
        path.join(outDir, "fluent-emoji"),
      );
    } else {
      log("emoji assets not found; skipping");
    }
  }

  const template = await fsp.readFile(templatePath, "utf8");
  await fsp.writeFile(
    path.join(outDir, "index.html"),
    renderIndexHtml(template, {
      stylesheets: viteFiles.css,
      modulePreloads: viteFiles.modulePreloads,
      version,
      entryJs: viteFiles.entryJs,
      langs,
      siteName,
      features,
    }),
  );
  await fsp.writeFile(
    path.join(outDir, "manifest.json"),
    renderManifest(version, siteName),
  );
  log(`assembled entry=${viteFiles.entryJs}`);
}

const MIME_TYPES = new Map(
  Object.entries({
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
  }),
);

// Requests that belong to the Worker, not the SPA. `/@user` intentionally stays
// on the client: it is a profile page, not an ActivityPub collection.
const PROXY_PREFIXES = [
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
];

const NON_SPA_PREFIXES = [
  "/api",
  "/streaming",
  "/miauth",
  "/login",
  "/oauth",
  "/.well-known",
  "/nodeinfo",
  "/users",
  "/files",
  "/proxy",
  "/url",
  "/twemoji",
  "/fluent-emoji",
  "/static-assets",
  "/assets",
  "/client-assets",
  "/vite",
];

function isUnder(pathname, prefixes) {
  return prefixes.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    ...headers,
  });
  res.end(body);
}

async function sendFile(res, filePath, immutable) {
  const stat = await fsp.stat(filePath);
  res.writeHead(200, {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Content-Type":
      MIME_TYPES.get(path.extname(filePath).toLowerCase()) ??
      "application/octet-stream",
    "Content-Length": stat.size,
    "Cache-Control": immutable
      ? "public, max-age=31536000, immutable"
      : "no-cache",
  });
  if (res.req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(filePath).pipe(res);
}

function proxyRequest(req, res, target) {
  const targetUrl = new URL(req.url, target);
  const headers = { ...req.headers, host: targetUrl.host };
  delete headers.origin;
  delete headers.referer;

  const client = targetUrl.protocol === "https:" ? https : http;
  const proxyReq = client.request(
    targetUrl,
    { method: req.method, headers },
    (proxyRes) => {
      const responseHeaders = { ...proxyRes.headers };
      // The browser sees one origin; CORS headers would only confuse caches.
      delete responseHeaders["access-control-allow-origin"];
      res.writeHead(proxyRes.statusCode ?? 502, responseHeaders);
      proxyRes.pipe(res);
    },
  );
  proxyReq.on("error", (error) => {
    console.error(
      `[misskey-client] proxy error ${targetUrl.href}`,
      error.message,
    );
    if (!res.headersSent) send(res, 502, "Bad Gateway");
  });
  req.pipe(proxyReq);
}

function proxyUpgrade(req, socket, head, target) {
  const targetUrl = new URL(req.url, target);
  const headers = [];
  for (const [name, value] of Object.entries(req.headers)) {
    if (name.toLowerCase() === "host") continue;
    headers.push(`${name}: ${Array.isArray(value) ? value.join(", ") : value}`);
  }
  const upstream = net.connect(
    Number(targetUrl.port || (targetUrl.protocol === "https:" ? 443 : 80)),
    targetUrl.hostname,
    () => {
      upstream.write(
        `GET ${targetUrl.pathname}${targetUrl.search} HTTP/1.1\r\nHost: ${targetUrl.host}\r\n${headers.join("\r\n")}\r\n\r\n`,
      );
      if (head?.length) upstream.write(head);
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
      const requestUrl = new URL(req.url, clientOrigin);
      let pathname;
      try {
        pathname = decodeURIComponent(requestUrl.pathname);
      } catch {
        send(res, 400, "Bad Request");
        return;
      }

      if (isUnder(pathname, PROXY_PREFIXES)) {
        proxyRequest(req, res, workerOrigin);
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        send(res, 405, "Method Not Allowed");
        return;
      }

      const relative = pathname.replace(/^\/+/, "");
      const filePath = path.resolve(outDir, relative);
      if (filePath !== outDir && !filePath.startsWith(`${outDir}${path.sep}`)) {
        send(res, 403, "Forbidden");
        return;
      }

      try {
        const stat = await fsp.stat(filePath);
        if (stat.isFile()) {
          await sendFile(
            res,
            filePath,
            pathname.startsWith("/vite/") || pathname.startsWith("/assets/"),
          );
          return;
        }
      } catch {
        // fall through
      }

      if (
        path.extname(pathname) === "" &&
        !isUnder(pathname, NON_SPA_PREFIXES)
      ) {
        await sendFile(res, path.join(outDir, "index.html"), false);
        return;
      }

      send(res, 404, "Not Found");
    } catch (error) {
      console.error("[misskey-client] request failed", error);
      if (!res.headersSent) send(res, 500, "Internal Server Error");
      else res.end();
    }
  });

  server.on("upgrade", (req, socket, head) => {
    proxyUpgrade(req, socket, head, workerOrigin);
  });

  return server;
}

function portInUse(port) {
  return new Promise((resolve) => {
    const probe = net.connect(port, "localhost");
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

async function waitForWorker() {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${workerOrigin}/health`);
      if (response.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Worker did not become ready at ${workerOrigin}/health`);
}

async function main() {
  if (clientPort === workerPort) {
    throw new Error(
      "MISSKEY_CLIENT_PORT and MISSKEY_WORKER_PORT must differ: the proxy and the Worker are separate processes.",
    );
  }

  await ensureSource();

  const manifestPath = path.join(frontendViteDir, "manifest.json");
  const needsBuild = forceBuild || !(await exists(manifestPath));
  if (needsBuild) await buildFrontend();
  else log(`reusing frontend build in ${frontendViteDir}`);

  await assemble();

  if (assembleOnly) {
    const { count, size } = await directorySummary(outDir);
    log(
      `packaged ${count} files (${(size / 1024 / 1024).toFixed(1)} MiB) into ${outDir}`,
    );
    return;
  }

  let worker = null;
  if (!noWorker) {
    if (await portInUse(workerPort)) {
      throw new Error(
        `port ${workerPort} is already in use. Stop the running dev server or pass --no-worker with INSTANCE_ORIGIN=${clientOrigin}.`,
      );
    }
    log(
      `starting Worker on ${workerOrigin} with INSTANCE_ORIGIN=${clientOrigin}`,
    );
    worker = spawn("bun", ["run", "dev"], {
      cwd: repoRoot,
      stdio: "inherit",
      env: {
        ...process.env,
        PORT: String(workerPort),
        INSTANCE_ORIGIN: clientOrigin,
      },
    });
    await waitForWorker();
  } else {
    log(
      `assuming a Worker is running on ${workerOrigin} with INSTANCE_ORIGIN=${clientOrigin}`,
    );
  }

  const server = createServer();
  server.listen(clientPort, "localhost", () => {
    log(`open ${clientOrigin}/`);
    log(`register a passkey at ${clientOrigin}/login`);
    log(`proxy ${workerOrigin} for /api, /miauth, /login, /streaming, ...`);
  });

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
