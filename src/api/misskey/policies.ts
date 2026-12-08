/**
 * Misskey role policies for a regular local account.
 *
 * The official client reads `instance.policies` and, once signed in,
 * `$i.policies` without optional chaining. Feature toggles must therefore
 * always be present. Values mirror Misskey's defaults except for Drive, chat,
 * search, invitation, and pinning, which this server does not implement yet.
 *
 * TODO: replace this fixed set with real role assignments when roles exist.
 */
export const MISSKEY_POLICIES = {
  gtlAvailable: true,
  ltlAvailable: true,
  canPublicNote: true,
  mentionLimit: 20,
  canInvite: false,
  inviteLimit: 0,
  inviteLimitCycle: 60 * 24 * 7,
  inviteExpirationTime: 0,
  canManageCustomEmojis: true,
  canManageAvatarDecorations: false,
  canSearchNotes: false,
  canSearchUsers: false,
  canUseTranslator: false,
  canHideAds: false,
  canCreateChannel: false,
  driveCapacityMb: 1024,
  maxFileSizeMb: 10,
  alwaysMarkNsfw: false,
  canUpdateBioMedia: false,
  pinLimit: 0,
  antennaLimit: 0,
  wordMuteLimit: 0,
  webhookLimit: 0,
  clipLimit: 0,
  noteEachClipsLimit: 0,
  userListLimit: 0,
  userEachUserListsLimit: 0,
  rateLimitFactor: 1,
  avatarDecorationLimit: 0,
  canImportAntennas: false,
  canImportBlocking: false,
  canImportFollowing: false,
  canImportMuting: false,
  canImportUserLists: false,
  chatAvailability: "unavailable",
  uploadableFileTypes: [
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
    "image/avif",
    "image/svg+xml",
  ],
  noteDraftLimit: 0,
  scheduledNoteLimit: 0,
  watermarkAvailable: false,
} as const;
