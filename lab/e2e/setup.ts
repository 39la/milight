// SPDX-License-Identifier: AGPL-3.0-or-later

import { existsSync } from "node:fs";

const ca = process.env.NODE_EXTRA_CA_CERTS;
if (ca == null || ca === "" || !existsSync(ca)) {
  throw new Error(
    "lab e2e tests need NODE_EXTRA_CA_CERTS pointing at lab/.state/certs/rootCA.crt. " +
      "Run `bun run test:lab` instead of invoking vitest directly.",
  );
}
