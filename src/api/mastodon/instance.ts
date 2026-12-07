import type { Env } from "../../env.ts";

export interface InstanceStats {
  users: number;
  posts: number;
  domains: number;
}

// TODO: contact, rules, and some stats are placeholders, not live values.
const SOFTWARE = "fedifaas";

function version(env: Env): string {
  return `${env.SOFTWARE_VERSION ?? "0.1.0"} (compatible; ${SOFTWARE})`;
}

export function serializeInstanceV1(
  env: Env,
  origin: string,
  stats: InstanceStats,
): Record<string, unknown> {
  const title = env.INSTANCE_NAME ?? "FediFaaS";
  return {
    uri: origin,
    title,
    short_description: "",
    description: "",
    email: "",
    version: version(env),
    urls: {
      streaming_api: `${origin}/api/v1/streaming`,
    },
    stats: {
      user_count: stats.users,
      status_count: stats.posts,
      domain_count: stats.domains,
    },
    thumbnail: "",
    // TODO: languages are not configurable yet.
    languages: ["ja", "en"],
    registrations: env.OPEN_REGISTRATIONS === "true",
    approval_required: false,
    invites_enabled: false,
    configuration: {
      statuses: {
        max_characters: 5000,
        max_media_attachments: 0,
        characters_reserved_per_url: 23,
      },
    },
  };
}

export function serializeInstanceV2(
  env: Env,
  origin: string,
  stats: InstanceStats,
): Record<string, unknown> {
  const title = env.INSTANCE_NAME ?? "FediFaaS";
  return {
    domain: new URL(origin).host,
    title,
    version: version(env),
    source_url: "https://github.com/aluqas/fedifaas-ts",
    description: "",
    usage: {
      users: {
        active_month: stats.users,
      },
    },
    thumbnail: {
      url: "",
      blurhash: null,
      versions: {},
    },
    // TODO: languages are not configurable yet.
    languages: ["ja", "en"],
    configuration: {
      urls: {
        streaming: `${origin}/api/v1/streaming`,
        status: `${origin}/users/{username}/statuses/{id}`,
      },
      accounts: {
        max_featured_tags: 10,
      },
      statuses: {
        max_characters: 5000,
        max_media_attachments: 0,
        characters_reserved_per_url: 23,
      },
      media_attachments: {
        supported_mime_types: [
          "image/jpeg",
          "image/png",
          "image/gif",
          "image/webp",
        ],
        image_size_limit: 10 * 1024 * 1024,
        image_matrix_limit: 16_777_216,
        video_size_limit: 40 * 1024 * 1024,
        video_frame_rate_limit: 60,
        video_matrix_limit: 2_304_000,
      },
      polls: {
        max_options: 4,
        max_characters_per_option: 50,
        min_expiration: 300,
        max_expiration: 2_629_746,
      },
      translation: {
        enabled: false,
      },
    },
    registrations: {
      enabled: env.OPEN_REGISTRATIONS === "true",
      approval_required: false,
      message: null,
    },
    contact: {
      email: "",
      account: null,
    },
    rules: [],
  };
}
