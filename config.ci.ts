// SPDX-License-Identifier: AGPL-3.0-or-later

import type { DeployConfig } from "./config.types.ts";

/**
 * CI-only config fixture.
 *
 * This is not an instance configuration: every value is a placeholder and no
 * Cloudflare resource is referenced. `.github/workflows/ci.yml` copies this
 * file to the git-ignored `config.ts` so that `cf workers types` and the
 * bundle check can run without credentials or real resource IDs.
 */
export const config: DeployConfig = {
  production: {
    workerName: "milight-ci",
    instanceName: "milight-ci",
    origin: "https://milight-ci.example.com",
    d1Id: "00000000-0000-4000-8000-000000000001",
    oauthKvId: "00000000000000000000000000000001",
    mediaBucket: "milight-ci-media",
    queueName: "milight-ci-queue",
  },
  preview: {
    workerName: "milight-ci-preview",
    instanceName: "milight-ci-preview",
    origin: "https://milight-ci-preview.example.com",
    d1Id: "00000000-0000-4000-8000-000000000002",
    oauthKvId: "00000000000000000000000000000002",
    mediaBucket: "milight-ci-preview-media",
    queueName: "milight-ci-preview-queue",
  },
};
