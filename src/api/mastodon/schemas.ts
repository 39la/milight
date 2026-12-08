import * as v from "valibot";

/** Query parameters for the Mastodon-realtime endpoint. */
export const mastodonStreamSchema = v.object({
  stream: v.optional(v.picklist(["user", "public", "local", "direct"]), "user"),
});
