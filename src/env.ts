export interface Env {
  /** D1 binding for users, actor keys, and Fedify's key-value store. */
  DB: D1Database;
  /**
   * Workers KV for OAuth clients, grants, authorization codes, and tokens.
   * Managed by `@cloudflare/workers-oauth-provider`; values are hashes.
   */
  OAUTH_KV: KVNamespace;
  /** Cloudflare Queue used by Fedify for inbox/outbox tasks. */
  QUEUE: Queue<unknown>;
  /** Durable Object namespace holding the realtime WebSocket sessions. */
  STREAMING: DurableObjectNamespace;
  /** R2 bucket for uploaded media (avatars, note images, custom emoji). */
  MEDIA: R2Bucket;

  /** Canonical origin, e.g. https://example.com. Falls back to the request origin. */
  INSTANCE_ORIGIN?: string;
  /** Human-readable instance name shown by NodeInfo and the placeholder page. */
  INSTANCE_NAME?: string;
  /** Software version advertised through NodeInfo. */
  SOFTWARE_VERSION?: string;

  /** `"true"` when `/login` accepts new accounts. */
  OPEN_REGISTRATIONS?: string;
  /** Base64-encoded 32-byte AES-GCM key used to encrypt actor private keys. */
  USER_KEK?: string;
}
