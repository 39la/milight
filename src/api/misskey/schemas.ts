import * as v from "valibot";

import { MAX_NOTE_CHARS } from "../../domain/posts.ts";
import { ACHIEVEMENT_NAMES } from "../../domain/achievements.ts";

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

export const followingSchema = v.object({
  userId: misskeyIdSchema,
  withReplies: v.optional(booleanParamSchema),
});

export const followingUpdateSchema = v.object({
  userId: misskeyIdSchema,
  notify: v.optional(v.nullable(v.picklist(["normal", "none"]))),
});

export const notificationsQuerySchema = v.object({
  includeTypes: stringArrayParamSchema,
  excludeTypes: stringArrayParamSchema,
  sinceDate: v.optional(integerParamSchema),
  untilDate: v.optional(integerParamSchema),
  markAsRead: v.optional(booleanParamSchema),
});

export const federationInstancesSchema = v.object({
  limit: v.optional(integerParamSchema),
  offset: v.optional(integerParamSchema),
  sort: v.optional(v.string()),
  host: v.optional(v.string()),
  blocked: v.optional(booleanParamSchema),
  notResponding: v.optional(booleanParamSchema),
  suspended: v.optional(booleanParamSchema),
  silenced: v.optional(booleanParamSchema),
  federating: v.optional(booleanParamSchema),
  subscribing: v.optional(booleanParamSchema),
  publishing: v.optional(booleanParamSchema),
});

export const federationUpdateRemoteUserSchema = v.object({
  userId: misskeyIdSchema,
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
    text: v.optional(
      v.nullable(v.pipe(v.string(), v.maxLength(MAX_NOTE_CHARS))),
    ),
    visibility: v.optional(noteVisibilitySchema),
    cw: v.optional(
      v.nullable(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
    ),
    sensitive: v.optional(booleanParamSchema),
    renoteId: v.optional(v.nullable(misskeyIdSchema)),
    replyId: v.optional(v.nullable(misskeyIdSchema)),
    fileIds: v.optional(v.pipe(v.array(misskeyIdSchema), v.maxLength(16))),
    mediaIds: v.optional(v.pipe(v.array(misskeyIdSchema), v.maxLength(16))),
    localOnly: v.optional(booleanParamSchema),
    visibleUserIds: v.optional(
      v.pipe(v.array(misskeyIdSchema), v.maxLength(100)),
    ),
    noExtractMentions: v.optional(booleanParamSchema),
    noExtractHashtags: v.optional(booleanParamSchema),
    noExtractEmojis: v.optional(booleanParamSchema),
    poll: v.optional(
      v.nullable(
        v.object({
          choices: v.pipe(
            v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(50))),
            v.minLength(2),
            v.maxLength(10),
          ),
          multiple: v.optional(booleanParamSchema),
          expiresAt: v.optional(v.nullable(integerParamSchema)),
          expiredAfter: v.optional(v.pipe(integerParamSchema, v.minValue(1))),
        }),
      ),
    ),
    reactionAcceptance: v.optional(
      v.nullable(
        v.picklist([
          "likeOnly",
          "likeOnlyForRemote",
          "nonSensitiveOnly",
          "nonSensitiveOnlyForLocalLikeOnlyForRemote",
        ]),
      ),
    ),
  }),
  v.check(
    (value) =>
      (value.text?.trim() ?? "") !== "" ||
      value.renoteId != null ||
      (value.fileIds?.length ?? 0) > 0 ||
      value.poll != null,
    "text, renoteId or fileIds is required",
  ),
  v.check(
    (value) =>
      value.fileIds == null ||
      new Set(value.fileIds).size === value.fileIds.length,
    "fileIds must be unique",
  ),
  v.check(
    (value) =>
      value.poll == null ||
      new Set(value.poll.choices).size === value.poll.choices.length,
    "poll choices must be unique",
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
  name: v.pipe(v.string(), v.trim(), v.maxLength(256)),
  value: v.pipe(v.string(), v.trim(), v.maxLength(1500)),
});

const notificationRecieveConfigValueSchema = v.union([
  v.object({
    type: v.picklist([
      "all",
      "following",
      "follower",
      "mutualFollow",
      "followingOrFollower",
      "never",
    ]),
  }),
  v.object({ type: v.literal("list"), userListId: misskeyIdSchema }),
]);

export const iUpdateSchema = v.object({
  name: v.optional(v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(50)))),
  description: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(1500)))),
  location: v.optional(
    v.nullable(v.pipe(v.string(), v.trim(), v.maxLength(50))),
  ),
  birthday: v.optional(v.nullable(birthdaySchema)),
  lang: v.optional(
    v.nullable(
      v.pipe(
        v.string(),
        v.maxLength(20),
        v.check(
          (value) =>
            value === "" || /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(value),
          "invalid language",
        ),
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
  followingVisibility: v.optional(
    v.picklist(["public", "followers", "private"]),
  ),
  followersVisibility: v.optional(
    v.picklist(["public", "followers", "private"]),
  ),
  publicReactions: v.optional(booleanParamSchema),
  avatarDecorations: v.optional(
    v.pipe(
      v.array(
        v.object({
          id: misskeyIdSchema,
          angle: v.optional(v.nullable(v.number())),
          flipH: v.optional(v.nullable(booleanParamSchema)),
          offsetX: v.optional(v.nullable(v.number())),
          offsetY: v.optional(v.nullable(v.number())),
        }),
      ),
      v.maxLength(16),
    ),
  ),
  alsoKnownAs: v.optional(
    v.pipe(
      v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(255))),
      v.maxLength(10),
    ),
  ),
  followedMessage: v.optional(v.nullable(v.pipe(v.string(), v.maxLength(256)))),
  notificationRecieveConfig: v.optional(
    v.record(v.string(), notificationRecieveConfigValueSchema),
  ),
  avatarId: v.optional(v.nullable(misskeyIdSchema)),
  bannerId: v.optional(v.nullable(misskeyIdSchema)),
});

export const notesByTagSchema = v.pipe(
  v.object({
    tag: v.optional(
      v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(100)),
    ),
    query: v.optional(v.array(v.array(v.string()))),
    reply: v.optional(booleanParamSchema),
    renote: v.optional(booleanParamSchema),
    withFiles: v.optional(booleanParamSchema),
    poll: v.optional(booleanParamSchema),
    limit: v.optional(integerParamSchema),
    untilId: v.optional(misskeyIdSchema),
    sinceId: v.optional(misskeyIdSchema),
  }),
  v.check(
    (value) =>
      value.tag != null ||
      (value.query != null && value.query.some((group) => group.length > 0)),
    "tag or query is required",
  ),
);

export const noteStateSchema = v.object({
  noteId: misskeyIdSchema,
});

const REACTION_SHORTCODE = /^:[a-zA-Z0-9_+-]+:$/;
/** Regional-indicator pairs (flags) are not Extended_Pictographic. */
const REACTION_FLAG = /^\p{Regional_Indicator}{2}$/u;

/** Misskey reactions are one emoji or a `:shortcode:` custom emoji. */
export function isValidReaction(value: string): boolean {
  if (value.length === 0 || value.length > 100) return false;
  if (/\s/.test(value)) return false;
  return (
    REACTION_SHORTCODE.test(value) ||
    REACTION_FLAG.test(value) ||
    /\p{Extended_Pictographic}/u.test(value)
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

export const achievementClaimSchema = v.object({
  name: v.picklist(ACHIEVEMENT_NAMES),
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
  query: v.pipe(v.string(), v.minLength(1)),
  offset: v.optional(integerParamSchema),
});

export const hashtagShowSchema = v.object({
  tag: v.pipe(v.string(), v.minLength(1)),
});

export const apUriSchema = v.object({
  uri: v.pipe(v.string(), v.minLength(1)),
});

const timelinePaginationFields = {
  limit: v.optional(integerParamSchema),
  sinceId: v.optional(misskeyIdSchema),
  untilId: v.optional(misskeyIdSchema),
  sinceDate: v.optional(integerParamSchema),
  untilDate: v.optional(integerParamSchema),
  allowPartial: v.optional(booleanParamSchema),
};

export const homeTimelineSchema = v.object({
  ...timelinePaginationFields,
  includeMyRenotes: v.optional(booleanParamSchema),
  includeRenotedMyNotes: v.optional(booleanParamSchema),
  includeLocalRenotes: v.optional(booleanParamSchema),
  withFiles: v.optional(booleanParamSchema),
  withRenotes: v.optional(booleanParamSchema),
});

export const localTimelineSchema = v.object({
  ...timelinePaginationFields,
  withFiles: v.optional(booleanParamSchema),
  withRenotes: v.optional(booleanParamSchema),
  withReplies: v.optional(booleanParamSchema),
});

export const globalTimelineSchema = v.object({
  ...timelinePaginationFields,
  withFiles: v.optional(booleanParamSchema),
  withRenotes: v.optional(booleanParamSchema),
});

export const hybridTimelineSchema = v.object({
  ...timelinePaginationFields,
  includeMyRenotes: v.optional(booleanParamSchema),
  includeRenotedMyNotes: v.optional(booleanParamSchema),
  includeLocalRenotes: v.optional(booleanParamSchema),
  withFiles: v.optional(booleanParamSchema),
  withRenotes: v.optional(booleanParamSchema),
  withReplies: v.optional(booleanParamSchema),
});

export const userNotesSchema = v.object({
  userId: misskeyIdSchema,
  withReplies: v.optional(booleanParamSchema),
  withRenotes: v.optional(booleanParamSchema),
  withChannelNotes: v.optional(booleanParamSchema),
  withFiles: v.optional(booleanParamSchema),
  ...timelinePaginationFields,
});

export const notesReactionsSchema = v.object({
  noteId: misskeyIdSchema,
  type: v.optional(v.nullable(v.string())),
  ...timelinePaginationFields,
});

export const notesChildrenSchema = v.object({
  noteId: misskeyIdSchema,
  ...timelinePaginationFields,
});

export const notesConversationSchema = v.object({
  noteId: misskeyIdSchema,
  limit: v.optional(integerParamSchema),
  offset: v.optional(integerParamSchema),
});

export const notesMentionsSchema = v.object({
  following: v.optional(booleanParamSchema),
  visibility: v.optional(v.string()),
  ...timelinePaginationFields,
});

export const pollVoteSchema = v.object({
  noteId: misskeyIdSchema,
  choice: v.pipe(integerParamSchema, v.minValue(0)),
});

export const notesRenotesSchema = v.object({
  noteId: misskeyIdSchema,
  ...timelinePaginationFields,
});

export const usersListSchema = v.object({
  limit: v.optional(integerParamSchema),
  offset: v.optional(integerParamSchema),
  sort: v.optional(
    v.picklist([
      "+follower",
      "-follower",
      "+createdAt",
      "-createdAt",
      "+updatedAt",
      "-updatedAt",
    ]),
  ),
  state: v.optional(v.picklist(["all", "alive"])),
  origin: v.optional(v.picklist(["combined", "local", "remote"])),
  hostname: v.optional(v.nullable(v.string())),
});

export const userRelationSchema = v.object({
  userId: v.union([misskeyIdSchema, v.array(misskeyIdSchema)]),
});

export const userMemoSchema = v.object({
  userId: misskeyIdSchema,
  memo: v.nullable(v.string()),
});

export const inviteDeleteSchema = v.object({
  inviteId: misskeyIdSchema,
});

export const inviteListSchema = v.object({
  limit: v.optional(integerParamSchema),
  sinceId: v.optional(misskeyIdSchema),
  untilId: v.optional(misskeyIdSchema),
  sinceDate: v.optional(integerParamSchema),
  untilDate: v.optional(integerParamSchema),
});
