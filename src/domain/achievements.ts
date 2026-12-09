// SPDX-License-Identifier: AGPL-3.0-or-later

import type { entities } from "misskey-js";

/**
 * Achievement IDs accepted by `/i/claim-achievement`.
 *
 * Upstream validates this as a JSON Schema enum. `satisfies` keeps the list
 * aligned with the pinned `misskey-js`, and the DB read layer uses
 * `isAchievementName` so callers can treat stored rows as typed names.
 */
export const ACHIEVEMENT_NAMES = [
  "notes1",
  "notes10",
  "notes100",
  "notes500",
  "notes1000",
  "notes5000",
  "notes10000",
  "notes20000",
  "notes30000",
  "notes40000",
  "notes50000",
  "notes60000",
  "notes70000",
  "notes80000",
  "notes90000",
  "notes100000",
  "login3",
  "login7",
  "login15",
  "login30",
  "login60",
  "login100",
  "login200",
  "login300",
  "login400",
  "login500",
  "login600",
  "login700",
  "login800",
  "login900",
  "login1000",
  "passedSinceAccountCreated1",
  "passedSinceAccountCreated2",
  "passedSinceAccountCreated3",
  "loggedInOnBirthday",
  "loggedInOnNewYearsDay",
  "noteClipped1",
  "noteFavorited1",
  "myNoteFavorited1",
  "profileFilled",
  "markedAsCat",
  "following1",
  "following10",
  "following50",
  "following100",
  "following300",
  "followers1",
  "followers10",
  "followers50",
  "followers100",
  "followers300",
  "followers500",
  "followers1000",
  "collectAchievements30",
  "viewAchievements3min",
  "iLoveMisskey",
  "foundTreasure",
  "client30min",
  "client60min",
  "noteDeletedWithin1min",
  "postedAtLateNight",
  "postedAt0min0sec",
  "selfQuote",
  "htl20npm",
  "viewInstanceChart",
  "outputHelloWorldOnScratchpad",
  "open3windows",
  "driveFolderCircularReference",
  "reactWithoutRead",
  "clickedClickHere",
  "justPlainLucky",
  "setNameToSyuilo",
  "cookieClicked",
  "brainDiver",
  "smashTestNotificationButton",
  "tutorialCompleted",
  "bubbleGameExplodingHead",
  "bubbleGameDoubleExplodingHead",
] as const satisfies readonly entities.AchievementName[];

export type AchievementName = (typeof ACHIEVEMENT_NAMES)[number];

const knownAchievementNames = new Set<string>(ACHIEVEMENT_NAMES);

export function isAchievementName(value: string): value is AchievementName {
  return knownAchievementNames.has(value);
}
