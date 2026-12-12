import type { Env } from "../../env.ts";
import { MISSKEY_POLICIES } from "./policies.ts";

export interface MisskeyStats {
  notes: number;
  localNotes: number;
  users: number;
  domains: number;
  reactions: number;
  replies: number;
  renotes: number;
}

export function serializeMisskeyStats(
  stats: MisskeyStats,
): Record<string, unknown> {
  return {
    notesCount: stats.notes,
    originalNotesCount: stats.localNotes,
    usersCount: stats.users,
    originalUsersCount: stats.users,
    instancesCount: stats.domains,
    reactionsCount: stats.reactions,
    pinnedNotesCount: 0,
    repliesCount: stats.replies,
    renotesCount: stats.renotes,
  };
}

/**
 * The official Misskey client reads `clientOptions` and `policies` without
 * optional chaining (for example `instance.clientOptions.entrancePageStyle`),
 * so the meta response must include them. Values mirror Misskey's defaults,
 * except for Drive and search, which this server does not implement.
 */
const CLIENT_OPTIONS = {
  entrancePageStyle: "classic",
  showTimelineForVisitor: true,
  // `/api/charts/active-users` is not implemented, and the official client
  // throws when it is missing, so the activity panel stays hidden.
  showActivitiesForVisitor: false,
} as const;

export function serializeMeta(
  env: Env,
  origin: string,
  stats: MisskeyStats,
): Record<string, unknown> {
  const open = env.OPEN_REGISTRATIONS === "true";
  return {
    name: env.INSTANCE_NAME ?? "milight",
    version: env.SOFTWARE_VERSION ?? "0.1.0",
    uri: origin,
    mediaProxy: `${origin}/proxy`,
    description: "",
    // TODO: languages are not configurable yet.
    langs: ["ja", "en"],
    // AGPL §13: the official client renders this as the "Source" link and the
    // modified-version notice. Keep it on a public repository that contains the
    // deployed commit. See docs/licensing.md.
    repositoryUrl: "https://github.com/39la/milight",
    disableRegistration: !open,
    maxNoteTextLength: 3000,
    maxFileSize: 10 * 1024 * 1024,
    notesCount: stats.notes,
    usersCount: stats.users,
    // The signup dialog reads these without optional chaining. This instance
    // has no server rules, TOS, email requirement, or captcha.
    serverRules: [],
    tosUrl: null,
    privacyPolicyUrl: null,
    emailRequiredForSignup: false,
    enableHcaptcha: false,
    enableMcaptcha: false,
    enableRecaptcha: false,
    enableTurnstile: false,
    enableTestcaptcha: false,
    // TODO: chat, search, and pinning are not implemented yet; the
    // corresponding policies stay disabled until those features exist.
    clientOptions: CLIENT_OPTIONS,
    policies: MISSKEY_POLICIES,
    // The official client maps over `instance.ads` unconditionally.
    ads: [],
    features: {
      registration: open,
      emailRequiredForSignup: false,
      localTimeline: true,
      globalTimeline: true,
      objectStorage: true,
      serviceWorker: false,
    },
  };
}
