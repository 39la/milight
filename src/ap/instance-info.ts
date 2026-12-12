// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  listInstanceMetadata,
  markInstanceFailure,
  upsertInstanceMetadata,
  type InstanceMetadata,
} from "../db/tables/instances.ts";
import type { Env } from "../env.ts";

/**
 * Best-effort NodeInfo discovery for `federation/instances`.
 *
 * Fetching is deliberately bounded and skipped for reserved test domains and
 * private hosts. Failures are cached briefly so a dead instance does not make
 * every API call wait on it.
 */

const TIMEOUT_MS = 5_000;
const FRESH_MS = 24 * 60 * 60 * 1000;

interface NodeInfoDocument {
  software?: { name?: unknown; version?: unknown };
  openRegistrations?: unknown;
  usage?: {
    users?: { total?: unknown };
    localPosts?: unknown;
  };
  metadata?: Record<string, unknown>;
}

function isTestDomain(domain: string): boolean {
  const value = domain.toLowerCase();
  return (
    value.endsWith(".example") ||
    value.endsWith(".test") ||
    value === "localhost" ||
    value.endsWith(".localhost")
  );
}

/** Rejects loopback/private targets before the Worker fetches them. */
function isPrivateHost(host: string): boolean {
  const value = host.toLowerCase();
  if (
    value === "localhost" ||
    value.endsWith(".localhost") ||
    value.endsWith(".local") ||
    value === "[::1]" ||
    value === "::1" ||
    value.startsWith("127.") ||
    value.startsWith("10.") ||
    value.startsWith("192.168.") ||
    value.startsWith("169.254.")
  ) {
    return true;
  }
  const match = /^172\.(\d+)\./.exec(value);
  return match != null && Number(match[1]) >= 16 && Number(match[1]) <= 31;
}

function isSafeDomain(domain: string): boolean {
  if (domain === "" || domain.length > 253) return false;
  if (!/^[a-z0-9.-]+$/i.test(domain)) return false;
  return !isPrivateHost(domain) && !isTestDomain(domain);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function integer(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null;
}

async function fetchJson(url: URL): Promise<unknown> {
  try {
    const response = await fetch(url, {
      headers: {
        accept: "application/json",
        "user-agent": "milight (+https://github.com/39la/milight)",
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "follow",
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export interface InstanceInfo {
  domain: string;
  softwareName: string | null;
  softwareVersion: string | null;
  name: string | null;
  description: string | null;
  openRegistrations: boolean | null;
  usersCount: number | null;
  notesCount: number | null;
  iconUrl: string | null;
  faviconUrl: string | null;
  themeColor: string | null;
  maintainerName: string | null;
  maintainerEmail: string | null;
}

export async function fetchNodeInfo(
  domain: string,
): Promise<InstanceInfo | null> {
  if (!isSafeDomain(domain)) return null;
  const links = await fetchJson(
    new URL(`https://${domain}/.well-known/nodeinfo`),
  );
  if (links == null || typeof links !== "object") return null;
  const linkList = (links as { links?: unknown }).links;
  if (!Array.isArray(linkList)) return null;
  const link = linkList
    .flatMap((entry) =>
      entry != null && typeof entry === "object"
        ? [entry as { rel?: unknown; href?: unknown }]
        : [],
    )
    .find(
      (entry) =>
        typeof entry.href === "string" &&
        (String(entry.rel).includes("2.1") ||
          String(entry.rel).includes("2.0")),
    );
  if (link == null || typeof link.href !== "string") return null;

  let nodeInfoUrl: URL;
  try {
    nodeInfoUrl = new URL(link.href);
  } catch {
    return null;
  }
  if (nodeInfoUrl.protocol !== "https:" || nodeInfoUrl.hostname !== domain) {
    return null;
  }
  const doc = await fetchJson(nodeInfoUrl);
  if (doc == null || typeof doc !== "object") return null;
  const info = doc as NodeInfoDocument;
  const metadata =
    info.metadata != null && typeof info.metadata === "object"
      ? info.metadata
      : {};
  return {
    domain,
    softwareName: text(info.software?.name),
    softwareVersion: text(info.software?.version),
    name: text(metadata.nodeName),
    description: text(metadata.nodeDescription),
    openRegistrations:
      typeof info.openRegistrations === "boolean"
        ? info.openRegistrations
        : null,
    usersCount: integer(info.usage?.users?.total),
    notesCount: integer(info.usage?.localPosts),
    iconUrl:
      text(metadata.iconUrl) ??
      text(metadata.logoImageUrl) ??
      text(metadata.bannerUrl),
    faviconUrl: text(metadata.faviconUrl),
    themeColor: text(metadata.themeColor),
    maintainerName: text(metadata.maintainerName),
    maintainerEmail: text(metadata.maintainerEmail),
  };
}

/** Refreshes metadata when it is missing or older than a day. */
export async function refreshInstanceMetadata(
  env: Env,
  domain: string,
  latestRequestReceivedAt: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  const info = await fetchNodeInfo(domain);
  if (info == null) {
    await markInstanceFailure(env.DB, domain, now, latestRequestReceivedAt);
    return;
  }
  await upsertInstanceMetadata(env.DB, {
    domain,
    software_name: info.softwareName,
    software_version: info.softwareVersion,
    name: info.name,
    description: info.description,
    open_registrations:
      info.openRegistrations == null ? null : info.openRegistrations ? 1 : 0,
    users_count: info.usersCount,
    notes_count: info.notesCount,
    icon_url: info.iconUrl,
    favicon_url: info.faviconUrl,
    theme_color: info.themeColor,
    maintainer_name: info.maintainerName,
    maintainer_email: info.maintainerEmail,
    is_not_responding: 0,
    info_updated_at: now,
    latest_request_received_at: latestRequestReceivedAt,
  });
}

export async function refreshStaleInstances(
  env: Env,
  instances: Array<{ domain: string; latestRequestReceivedAt: string | null }>,
): Promise<void> {
  const metadata = await listInstanceMetadata(
    env.DB,
    instances.map((instance) => instance.domain),
  );
  const stale = instances.filter((instance) => {
    if (isTestDomain(instance.domain)) return false;
    const current = metadata.get(instance.domain);
    if (current == null) return true;
    return Date.now() - Date.parse(current.info_updated_at) > FRESH_MS;
  });
  await Promise.all(
    stale
      .slice(0, 10)
      .map((instance) =>
        refreshInstanceMetadata(
          env,
          instance.domain,
          instance.latestRequestReceivedAt,
        ),
      ),
  );
}

export function applyInstanceMetadata(
  instance: {
    domain: string;
    users: number;
    notes: number;
    latestSeen: string;
    isNotResponding: boolean;
  },
  metadata: InstanceMetadata | null,
): Record<string, unknown> {
  return {
    softwareName: metadata?.software_name ?? null,
    softwareVersion: metadata?.software_version ?? null,
    openRegistrations:
      metadata?.open_registrations == null
        ? null
        : metadata.open_registrations === 1,
    name: metadata?.name ?? null,
    description: metadata?.description ?? null,
    maintainerName: metadata?.maintainer_name ?? null,
    maintainerEmail: metadata?.maintainer_email ?? null,
    iconUrl: metadata?.icon_url ?? null,
    faviconUrl: metadata?.favicon_url ?? null,
    themeColor: metadata?.theme_color ?? null,
    usersCount: metadata?.users_count ?? instance.users,
    notesCount: metadata?.notes_count ?? instance.notes,
    isNotResponding:
      metadata == null
        ? instance.isNotResponding
        : metadata.is_not_responding === 1,
    infoUpdatedAt: metadata?.info_updated_at ?? instance.latestSeen,
  };
}
