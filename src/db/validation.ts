import { createInsertSchema } from "drizzle-valibot";
import * as v from "valibot";

import * as schema from "./schema.ts";

/**
 * Runtime validation for low-frequency writes.
 *
 * Drizzle is the source of truth for column shape; these schemas catch drift
 * before a bad row reaches D1. Hot paths (notes, notifications, reactions)
 * stay type-only so the free-tier CPU budget is not spent on redundant parses.
 */
export const insertSchemas = {
  app: createInsertSchema(schema.apps),
  token: createInsertSchema(schema.tokens),
  miauthSession: createInsertSchema(schema.miauth_sessions),
  loginSession: createInsertSchema(schema.login_sessions),
  file: createInsertSchema(schema.files),
  customEmoji: createInsertSchema(schema.custom_emojis),
  user: createInsertSchema(schema.users),
  actorKey: createInsertSchema(schema.actor_keys),
  credential: createInsertSchema(schema.webauthn_credentials, {
    public_key: v.instance(Uint8Array),
  }),
  challenge: createInsertSchema(schema.webauthn_challenges),
  registryItem: createInsertSchema(schema.registry_items),
  marker: createInsertSchema(schema.markers),
  achievement: createInsertSchema(schema.achievements),
};

export function parseRow<TSchema extends v.GenericSchema>(
  schema: TSchema,
  value: unknown,
): v.InferOutput<TSchema> {
  return v.parse(schema, value);
}
