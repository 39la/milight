import * as v from "valibot";

import { MAX_NOTE_CHARS } from "../../domain/posts.ts";

/**
 * Request schemas for the Misskey facade.
 *
 * `readParams` merges query strings and JSON bodies, so a field can arrive as
 * either a number or a numeric string. The helpers below normalize both.
 */

export const misskeyIdSchema = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(128),
);

/** Misskey local usernames are case-insensitive and stored lowercase. */
export const usernameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.transform((value) => value.toLowerCase()),
  v.regex(/^[a-z0-9_]{1,30}$/),
);

/**
 * `POST /api/signup`.
 *
 * The official client sends a password and optional captcha fields. FedifaaS
 * is passkey-only, so those fields are accepted for wire compatibility and
 * ignored; the returned token is the account's credential until a passkey is
 * registered at `/login`.
 */
export const signupSchema = v.object({
  username: usernameSchema,
  password: v.optional(v.string()),
  emailAddress: v.optional(v.string()),
  invitationCode: v.optional(v.string()),
});

export const integerParamSchema = v.union([
  v.pipe(v.number(), v.integer()),
  v.pipe(v.string(), v.regex(/^\d+$/), v.transform(Number)),
]);

export const booleanParamSchema = v.pipe(
  v.union([v.boolean(), v.picklist(["true", "false", "1", "0"])]),
  v.transform((value) => value === true || value === "true" || value === "1"),
);

/** Query strings can carry a repeated parameter as a string or an array. */
export const stringArrayParamSchema = v.pipe(
  v.optional(v.union([v.string(), v.array(v.string())]), []),
  v.transform((value) => (typeof value === "string" ? [value] : value)),
);

export const registryQuerySchema = v.object({
  key: v.optional(v.pipe(v.string(), v.minLength(1))),
  scope: stringArrayParamSchema,
});

export const registrySetSchema = v.object({
  key: v.pipe(v.string(), v.minLength(1)),
  scope: stringArrayParamSchema,
  value: v.unknown(),
});

export const userIdBodySchema = v.object({
  userId: misskeyIdSchema,
});

export const followingSchema = userIdBodySchema;

export const notificationsQuerySchema = v.object({
  includeTypes: stringArrayParamSchema,
  excludeTypes: stringArrayParamSchema,
  markAsRead: v.optional(booleanParamSchema),
});

export const federationInstancesSchema = v.object({
  limit: v.optional(integerParamSchema),
  sort: v.optional(v.string()),
});

export const emojiNameSchema = v.pipe(
  v.string(),
  v.trim(),
  v.regex(/^[a-zA-Z0-9_]{1,100}$/),
);

export const emojiAddSchema = v.object({
  name: emojiNameSchema,
  fileId: misskeyIdSchema,
  category: v.optional(v.nullable(v.string())),
  aliases: v.optional(v.union([v.array(v.string()), v.string()])),
  license: v.optional(v.nullable(v.string())),
  isSensitive: v.optional(booleanParamSchema),
  localOnly: v.optional(booleanParamSchema),
  roleIdsThatCanBeUsedThisEmojiAsReaction: v.optional(v.array(v.string())),
});

export const emojiUpdateSchema = v.object({
  id: v.optional(emojiNameSchema),
  name: v.optional(emojiNameSchema),
  fileId: v.optional(misskeyIdSchema),
  category: v.optional(v.nullable(v.string())),
  aliases: v.optional(v.union([v.array(v.string()), v.string()])),
  license: v.optional(v.nullable(v.string())),
  isSensitive: v.optional(booleanParamSchema),
  localOnly: v.optional(booleanParamSchema),
  roleIdsThatCanBeUsedThisEmojiAsReaction: v.optional(v.array(v.string())),
});

export const paginationSchema = v.object({
  limit: v.optional(integerParamSchema),
  untilId: v.optional(misskeyIdSchema),
  sinceId: v.optional(misskeyIdSchema),
});

export const noteVisibilitySchema = v.picklist([
  "public",
  "home",
  "followers",
  "specified",
]);

export const noteCreateSchema = v.pipe(
  v.object({
    text: v.optional(v.pipe(v.string(), v.maxLength(MAX_NOTE_CHARS))),
    visibility: v.optional(noteVisibilitySchema),
    cw: v.optional(v.nullable(v.string())),
    sensitive: v.optional(booleanParamSchema),
    renoteId: v.optional(v.nullable(misskeyIdSchema)),
    replyId: v.optional(v.nullable(misskeyIdSchema)),
    fileIds: v.optional(v.pipe(v.array(misskeyIdSchema), v.maxLength(16))),
  }),
  v.check(
    (value) => (value.text?.trim() ?? "") !== "" || value.renoteId != null,
    "text or renoteId is required",
  ),
);

function isRealDay(value: string): boolean {
  const date = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export const birthdaySchema = v.pipe(
  v.string(),
  v.regex(/^\d{4}-\d{2}-\d{2}$/),
  v.check(isRealDay, "invalid date"),
);

export const profileFieldSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.maxLength(255)),
  value: v.pipe(v.string(), v.trim(), v.maxLength(2048)),
});

export const iUpdateSchema = v.object({
  name: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(50))),
  description: v.optional(v.pipe(v.string(), v.maxLength(2048))),
  location: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(50))),
  birthday: v.optional(v.nullable(birthdaySchema)),
  lang: v.optional(
    v.nullable(
      v.pipe(
        v.string(),
        v.maxLength(20),
        v.transform((value) => (value === "" ? null : value)),
      ),
    ),
  ),
  fields: v.optional(v.pipe(v.array(profileFieldSchema), v.maxLength(16))),
  isBot: v.optional(booleanParamSchema),
  isCat: v.optional(booleanParamSchema),
  isLocked: v.optional(booleanParamSchema),
  noCrawle: v.optional(booleanParamSchema),
  preventAiLearning: v.optional(booleanParamSchema),
  isExplorable: v.optional(booleanParamSchema),
  hideOnlineStatus: v.optional(booleanParamSchema),
  memo: v.optional(v.nullable(v.string())),
  avatarId: v.optional(v.nullable(misskeyIdSchema)),
  bannerId: v.optional(v.nullable(misskeyIdSchema)),
});

export const notesByTagSchema = v.object({
  tag: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
  limit: v.optional(integerParamSchema),
  untilId: v.optional(misskeyIdSchema),
  sinceId: v.optional(misskeyIdSchema),
});

export const noteStateSchema = v.object({
  noteId: misskeyIdSchema,
});

const REACTION_SHORTCODE = /^:[a-zA-Z0-9_+-]+:$/;

/** Misskey reactions are one emoji or a `:shortcode:` custom emoji. */
export function isValidReaction(value: string): boolean {
  if (value.length === 0 || value.length > 100) return false;
  if (/\s/.test(value)) return false;
  return (
    REACTION_SHORTCODE.test(value) || /\p{Extended_Pictographic}/u.test(value)
  );
}

export const reactionSchema = v.pipe(
  v.string(),
  v.check(isValidReaction, "Invalid reaction."),
);

export const noteReactionCreateSchema = v.object({
  noteId: misskeyIdSchema,
  reaction: reactionSchema,
});

export const notificationMarkReadSchema = v.object({
  notificationId: misskeyIdSchema,
});

export const achievementClaimSchema = v.object({
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
});

export const emojiCopySchema = v.object({
  emojiId: v.pipe(v.string(), v.minLength(1)),
});

export const emojiNameBodySchema = v.object({
  name: emojiNameSchema,
});

export const driveFileIdSchema = v.object({
  fileId: misskeyIdSchema,
});

export const driveUploadSchema = v.object({
  name: v.optional(v.string()),
  comment: v.optional(v.string()),
  isSensitive: v.optional(booleanParamSchema),
});

export const notePartialBulkSchema = v.object({
  noteIds: v.pipe(v.array(misskeyIdSchema), v.minLength(1), v.maxLength(100)),
});

export const userChartSchema = v.object({
  userId: misskeyIdSchema,
  limit: v.optional(integerParamSchema),
  span: v.optional(v.picklist(["day", "hour"])),
});

export const notesSearchSchema = v.object({
  localOnly: v.optional(booleanParamSchema),
  local: v.optional(booleanParamSchema),
  host: v.optional(v.string()),
  reply: v.optional(booleanParamSchema),
  renote: v.optional(booleanParamSchema),
  withFiles: v.optional(booleanParamSchema),
  poll: v.optional(booleanParamSchema),
});

export const hashtagSearchSchema = v.object({
  query: v.optional(v.string()),
});

export const hashtagShowSchema = v.object({
  tag: v.pipe(v.string(), v.minLength(1)),
});

export const apUriSchema = v.object({
  uri: v.pipe(v.string(), v.minLength(1)),
});
