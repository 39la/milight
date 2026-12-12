import { gt, lt } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";

/** Cursor pagination shared by posts, favourites, announces, and bookmarks. */
export interface PageIds {
  limit: number;
  maxId?: string;
  sinceId?: string;
  /** Inclusive lower bound on `published_at` / `created_at` (ISO 8601). */
  sinceDate?: string;
  /** Exclusive upper bound on `published_at` / `created_at` (ISO 8601). */
  untilDate?: string;
  /** Misskey returns ascending rows when only `sinceId` is supplied. */
  ascending?: boolean;
}

export function idConditions(column: AnySQLiteColumn, options: PageIds) {
  return [
    ...(options.maxId == null ? [] : [lt(column, options.maxId)]),
    ...(options.sinceId == null ? [] : [gt(column, options.sinceId)]),
  ];
}
