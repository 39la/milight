// SPDX-License-Identifier: AGPL-3.0-or-later

import type { Federation } from "@fedify/fedify";

import type { Env } from "../env.ts";
import {
  buildCachedFederation,
  configureFederation,
  createFederationBuilderForEnv,
  createFederationCache,
} from "./federation-core.ts";

/**
 * Outbound-only federation instance.
 *
 * Used by API sends, remote actor/object resolution, and the queue consumer.
 * It registers the dispatchers Fedify needs to build and deliver activities,
 * but not the inbox listeners, so those modules (and their vocab classes) are
 * never evaluated on an outbound-only isolate.
 */
const builder = createFederationBuilderForEnv();
configureFederation(builder);
const cache = createFederationCache();

export async function buildOutboundFederation(
  env: Env,
  request?: Request,
): Promise<Federation<Env>> {
  return await buildCachedFederation(builder, cache, env, request);
}
