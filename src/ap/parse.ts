import {
  Hashtag,
  Mention,
  PropertyValue,
  Question,
  type Activity,
  type Actor,
  type Note,
} from "@fedify/vocab";
import type { PollPayload } from "../db/schema.ts";

import type { RemoteActorProfile } from "../domain/actors.ts";
import { visibilityFromAudience, type Visibility } from "../domain/posts.ts";
import { sanitizeRemoteHtml } from "../lib/html.ts";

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

function urlOf(value: URL | { href?: URL | null } | null): string | null {
  if (value == null) return null;
  return value instanceof URL ? value.href : (value.href?.href ?? null);
}

async function actorImageUrl(
  actor: Actor,
  kind: "icon" | "image",
): Promise<string | null> {
  // Misskey (and many Fediverse servers) embed `Image { url }` without an
  // `id`. `iconId`/`imageId` only return the object's `@id`, so read the
  // embedded object's URL instead of dropping the avatar.
  const direct = kind === "icon" ? actor.iconId?.href : actor.imageId?.href;
  const images =
    kind === "icon"
      ? actor.getIcons({ suppressError: true, dereference: false })
      : actor.getImages({ suppressError: true, dereference: false });
  try {
    for await (const image of images) {
      const value = image.url;
      const url =
        value instanceof URL
          ? value.href
          : value != null && typeof value === "object" && "href" in value
            ? ((value as { href?: URL | null }).href?.href ?? null)
            : typeof value === "string"
              ? value
              : null;
      if (url != null) return url;
      if (image.id?.href != null) return image.id.href;
    }
  } catch {
    // An unreadable icon/image must not discard the rest of the profile.
  }
  return direct ?? null;
}

/** Extracts the fields the `actors` table can store from a fetched actor. */
export async function parseRemoteActor(
  actor: Actor,
): Promise<RemoteActorProfile> {
  const fields: { name: string; value: string }[] = [];
  let birthday: string | null = null;
  for await (const attachment of actor.getAttachments()) {
    if (!(attachment instanceof PropertyValue)) continue;
    const name = attachment.name?.toString() ?? "";
    const value = attachment.value?.toString() ?? "";
    fields.push({ name, value });
    if (
      name.toLowerCase() === "vcard:bday" &&
      /^\d{4}-\d{2}-\d{2}$/.test(value)
    ) {
      birthday = value;
    }
  }
  const [iconUrl, imageUrl] = await Promise.all([
    actorImageUrl(actor, "icon"),
    actorImageUrl(actor, "image"),
  ]);
  return {
    preferred_username: actor.preferredUsername?.toString() ?? undefined,
    name: actor.name?.toString() ?? null,
    summary:
      actor.summary == null
        ? null
        : sanitizeRemoteHtml(actor.summary.toString()),
    url: urlOf(actor.url),
    inbox_url: actor.inboxId?.href ?? null,
    shared_inbox_url: actor.endpoints?.sharedInbox?.href ?? null,
    followers_url: actor.followersId?.href ?? null,
    following_url: actor.followingId?.href ?? null,
    outbox_url: actor.outboxId?.href ?? null,
    liked_url: actor.likedId?.href ?? null,
    icon_url: iconUrl,
    image_url: imageUrl,
    fields,
    is_locked: actor.manuallyApprovesFollowers === true,
    birthday,
  };
}

export interface RemoteAttachment {
  url: string;
  mediaType: string;
  name: string;
  width: number | null;
  height: number | null;
  isSensitive: boolean;
}

export interface RemoteEmoji {
  /** Shortcode without colons. */
  name: string;
  url: string;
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
  attachments: RemoteAttachment[];
  emojis: RemoteEmoji[];
  tags: string[];
  mentions: string[];
  /** `to` / `cc` audience URIs, used to recover direct recipients. */
  audienceUris: string[];
  poll: PollPayload | null;
  visibility: Visibility;
  rawJson: string;
}

function nameOf(value: unknown): string {
  if (value == null) return "";
  return (value as { toString(): string }).toString();
}

async function parseAttachments(
  note: Note | Question,
): Promise<RemoteAttachment[]> {
  const attachments: RemoteAttachment[] = [];
  for await (const item of note.getAttachments({
    suppressError: true,
    dereference: false,
  })) {
    const value = item as {
      urlId?: URL | null;
      url?: URL | { href?: URL | null } | null;
      href?: URL | null;
      mediaType?: string | null;
      name?: unknown;
      width?: number | null;
      height?: number | null;
      sensitive?: boolean | null;
    };
    const url =
      value.urlId?.href ?? urlOf(value.url ?? null) ?? value.href?.href ?? null;
    if (url == null) continue;
    attachments.push({
      url,
      mediaType: value.mediaType ?? "application/octet-stream",
      name: nameOf(value.name),
      width: value.width ?? null,
      height: value.height ?? null,
      isSensitive: value.sensitive ?? note.sensitive ?? false,
    });
  }
  return attachments;
}

const EMOJI_TYPE = "http://joinmastodon.org/ns#Emoji";

export async function parseRemoteEmojis(object: {
  getTags: (options?: object) => AsyncIterable<unknown>;
}): Promise<RemoteEmoji[]> {
  const emojis = new Map<string, RemoteEmoji>();
  for await (const tag of object.getTags({
    suppressError: true,
    dereference: false,
  })) {
    const typeId = (tag as { constructor?: { typeId?: URL } }).constructor
      ?.typeId;
    if (typeId?.href !== EMOJI_TYPE) continue;
    const value = tag as {
      name?: unknown;
      toJsonLd?: () => Promise<Record<string, unknown>>;
    };
    const name = nameOf(value.name).replace(/^:+|:+$/g, "");
    const json = (await value.toJsonLd?.()) ?? {};
    const icon = json.icon;
    const iconUrl =
      typeof icon === "string"
        ? icon
        : icon instanceof URL
          ? icon.href
          : icon != null && typeof icon === "object"
            ? ((icon as { url?: unknown }).url ?? (icon as { id?: unknown }).id)
            : null;
    const url =
      typeof iconUrl === "string"
        ? iconUrl
        : iconUrl instanceof URL
          ? iconUrl.href
          : null;
    if (name === "" || url == null) continue;
    emojis.set(name, { name, url });
  }
  return [...emojis.values()];
}

export async function parseRemoteActorEmojis(
  actor: Actor,
): Promise<RemoteEmoji[]> {
  return await parseRemoteEmojis(actor);
}

/**
 * Returns `null` when the Note has no id or is attributed to another actor.
 * The caller supplies the sender URI, the actor's followers collection, and a
 * fallback timestamp so the result is deterministic.
 */
async function pollChoices(
  question: Question,
): Promise<{ choices: string[]; multiple: boolean }> {
  const exclusive: string[] = [];
  const inclusive: string[] = [];
  for await (const choice of question.getExclusiveOptions()) {
    const name = nameOf((choice as { name?: unknown }).name);
    if (name !== "") exclusive.push(name);
  }
  for await (const choice of question.getInclusiveOptions()) {
    const name = nameOf((choice as { name?: unknown }).name);
    if (name !== "") inclusive.push(name);
  }
  return inclusive.length > 0
    ? { choices: inclusive, multiple: true }
    : { choices: exclusive, multiple: false };
}

export async function parseRemoteNote(
  note: Note | Question,
  options: { actorUri: string; followersUri: string | null; now: string },
): Promise<RemoteNote | null> {
  const uri = note.id?.href;
  if (uri == null) return null;

  const attribution = note.attributionId?.href;
  if (attribution != null && attribution !== options.actorUri) return null;

  const to = note.toIds.map((value) => value.href);
  const cc = note.ccIds.map((value) => value.href);
  const attachments = await parseAttachments(note);
  const emojis = await parseRemoteEmojis(note);
  const tags: string[] = [];
  const mentions: string[] = [];
  for await (const tag of note.getTags()) {
    if (tag instanceof Hashtag) {
      const name = tag.name?.toString().replace(/^#/, "").toLowerCase();
      if (name != null && name !== "") tags.push(name);
    } else if (tag instanceof Mention && tag.href != null) {
      mentions.push(tag.href.href);
    }
  }
  const url =
    note.url instanceof URL ? note.url.href : (note.url?.href?.href ?? uri);
  const poll =
    note instanceof Question
      ? await pollChoices(note).then(({ choices, multiple }) => ({
          choices,
          multiple,
          expiresAt:
            note.endTime == null
              ? null
              : Number(note.endTime.epochMilliseconds),
        }))
      : null;

  return {
    uri,
    url,
    contentHtml: sanitizeRemoteHtml(note.content?.toString() ?? ""),
    summary:
      note.summary == null ? null : sanitizeRemoteHtml(note.summary.toString()),
    sensitive: note.sensitive ?? false,
    publishedAt: note.published?.toString() ?? options.now,
    inReplyToUri: note.replyTargetId?.href ?? null,
    quoteUri: note.quoteId?.href ?? note.quoteUrl?.href ?? null,
    attachments,
    emojis,
    tags,
    mentions,
    audienceUris: [...new Set([...to, ...cc])],
    poll,
    visibility: visibilityFromAudience(to, cc, options.followersUri),
    rawJson: JSON.stringify(await note.toJsonLd()),
  };
}
