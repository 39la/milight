import * as v from "valibot";

/** Query parameters for the Mastodon-realtime endpoint. */
export const mastodonStreamSchema = v.object({
  stream: v.optional(v.picklist(["user", "public", "local", "direct"]), "user"),
});

export const mastodonBooleanSchema = v.pipe(
  v.union([v.boolean(), v.picklist(["true", "false", "1", "0"])]),
  v.transform((value) => value === true || value === "true" || value === "1"),
);

export const mastodonStatusCreateSchema = v.object({
  status: v.optional(v.string()),
  in_reply_to_id: v.optional(v.string()),
  visibility: v.optional(v.unknown()),
  spoiler_text: v.optional(v.string()),
  sensitive: v.optional(mastodonBooleanSchema),
  language: v.optional(v.string()),
});

export const mastodonStatusUpdateSchema = v.object({
  status: v.optional(v.string()),
  spoiler_text: v.optional(v.string()),
  sensitive: v.optional(mastodonBooleanSchema),
});

export const mastodonAccountUpdateSchema = v.object({
  display_name: v.optional(v.nullable(v.string())),
  note: v.optional(v.nullable(v.string())),
});
