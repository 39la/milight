import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { loadConfig } from "./config.ts";

export default defineConfig(({ mode }) => {
  const config = loadConfig(mode);

  return {
    worker: {
      name: config.worker.name,
      exports: {
        StreamingHub: exports.durableObject({ storage: "sqlite" }),
      },
      compatibilityDate: config.worker.compatibilityDate,
      compatibilityFlags: ["nodejs_compat"],
      entrypoint,
      env: {
        DB: bindings.d1({
          name: config.worker.name,
          id: config.local ? config.d1.localId : config.d1.productionId,
        }),
        // OAuth clients, grants, codes, and access tokens. The provider stores
        // only hashes; see docs/design/auth.md.
        OAUTH_KV: bindings.kv({
          id: config.local
            ? config.oauthKv.localId
            : config.oauthKv.productionId,
        }),
        QUEUE: bindings.queue({ name: config.worker.queueName }),
        STREAMING: bindings.durableObject({
          worker: config.worker.name,
          exportName: "StreamingHub",
        }),
        INSTANCE_NAME: bindings.text(config.worker.instanceName),
        SOFTWARE_VERSION: bindings.text(config.worker.softwareVersion),
        // The canonical origin must be an absolute URL. Local development uses
        // the Vite+ dev server; production supplies it as a secret.
        INSTANCE_ORIGIN: config.local
          ? bindings.text(config.origin)
          : bindings.secret(),
        OPEN_REGISTRATIONS: bindings.text(String(config.registration.open)),
        USER_KEK: bindings.secret(),
      },
      triggers: [
        triggers.queue({
          name: config.worker.queueName,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 5,
        }),
      ],
    },
  };
});
