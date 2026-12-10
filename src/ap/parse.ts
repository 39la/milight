import { type Activity, type Actor, type Note } from "@fedify/vocab";

import type { RemoteActorProfile } from "../domain/actors.ts";
import { visibilityFromAudience, type Visibility } from "../domain/posts.ts";

/**
 * Parsing boundary for ActivityPub objects.
 *
 * Fedify's vocabulary getters are nullable by design (`URL | null`), and the
 * protocol allows fields to be missing. Handlers should not repeat those
 * checks: these functions turn an object into a small, non-null shape or
 * return `null` when the object is unusable.
 */

const ACTIVITYSTREAMS_NS = "https://www.w3.org/ns/activitystreams#";

/**
 * A stable activity name for the `activities.type` column. The constructor
 * name changes when the bundle minifies; the static `typeId` does not.
 */
export function activityType(activity: Activity): string {
  const typeId = (activity.constructor as { typeId?: URL }).typeId;
  if (typeId == null) return "Activity";
  return typeId.href.startsWith(ACTIVITYSTREAMS_NS)
    ? typeId.href.slice(ACTIVITYSTREAMS_NS.length)
    : typeId.href;
}

function urlOf(value: URL | { href: URL | null } | null): string | null {
  if (value == null) return null;
  return value instanceof URL ? value.href : (value.href?.href ?? null);
}

/** Extracts the fields the `actors` table can store from a fetched actor. */
export function parseRemoteActor(actor: Actor): RemoteActorProfile {
  return {
    preferred_username: actor.preferredUsername?.toString() ?? undefined,
    name: actor.name?.toString() ?? null,
    summary: actor.summary?.toString() ?? null,
    url: urlOf(actor.url),
    inbox_url: actor.inboxId?.href ?? null,
    shared_inbox_url: actor.endpoints?.sharedInbox?.href ?? null,
    followers_url: actor.followersId?.href ?? null,
    following_url: actor.followingId?.href ?? null,
    outbox_url: actor.outboxId?.href ?? null,
    liked_url: actor.likedId?.href ?? null,
    icon_url: actor.iconId?.href ?? null,
    image_url: actor.imageId?.href ?? null,
  };
}

export interface RemoteNote {
  uri: string;
  url: string;
  contentHtml: string;
  summary: string | null;
  sensitive: boolean;
  publishedAt: string;
  inReplyToUri: string | null;
  quoteUri: string | null;
  visibility: Visibility;
  rawJson: string;
}

/**
 * Returns `null` when the Note has no id or is attributed to another actor.
 * The caller supplies the sender URI, the actor's followers collection, and a
 * fallback timestamp so the result is deterministic.
 */
export async function parseRemoteNote(
  note: Note,
  options: { actorUri: string; followersUri: string | null; now: string },
): Promise<RemoteNote | null> {
  const uri = note.id?.href;
  if (uri == null) return null;

  const attribution = note.attributionId?.href;
  if (attribution != null && attribution !== options.actorUri) return null;

  const to = note.toIds.map((value) => value.href);
  const cc = note.ccIds.map((value) => value.href);
  const url =
    note.url instanceof URL ? note.url.href : (note.url?.href?.href ?? uri);

  return {
    uri,
    url,
    contentHtml: note.content?.toString() ?? "",
    summary: note.summary?.toString() ?? null,
    sensitive: note.sensitive ?? false,
    publishedAt: note.published?.toString() ?? options.now,
    inReplyToUri: note.replyTargetId?.href ?? null,
    quoteUri: note.quoteId?.href ?? note.quoteUrl?.href ?? null,
    visibility: visibilityFromAudience(to, cc, options.followersUri),
    rawJson: JSON.stringify(await note.toJsonLd()),
  };
}
