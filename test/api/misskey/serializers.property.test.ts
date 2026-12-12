import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import type { ActorRecord } from "../../../src/db/tables/actors.ts";
import type { PostRecord } from "../../../src/db/tables/posts.ts";
import {
  misskeyVisibility,
  serializeNote,
  serializeUser,
} from "../../../src/api/misskey/serializers.ts";

const VISIBILITIES = ["public", "unlisted", "followers", "direct"] as const;
const MISSKEY_VISIBILITIES = ["public", "home", "followers", "specified"];

const actor = {
  id: "actor-1",
  user_id: "user-1",
  type: "Person",
  preferred_username: "alice",
  domain: null,
  uri: "https://example.test/users/alice",
  url: "https://example.test/@alice",
  name: "Alice",
  summary: "bio",
  inbox_url: null,
  outbox_url: null,
  followers_url: null,
  following_url: null,
  liked_url: null,
  featured_url: null,
  shared_inbox_url: null,
  public_key_id: null,
  public_key_pem: null,
  icon_url: null,
  image_url: null,
  fields: [],
  is_locked: 0,
  birthday: null,
  raw_json: null,
  fetched_at: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
} as unknown as ActorRecord;

const basePost = {
  id: "post-1",
  actor_id: actor.id,
  uri: "https://example.test/notes/1",
  url: "https://example.test/notes/1",
  type: "Note",
  content_html: "<p>Hello</p>",
  content_source: "Hello",
  summary: null,
  sensitive: 0,
  visibility: "public",
  language: null,
  published_at: "2026-01-01T00:00:00.000Z",
  edited_at: null,
  deleted_at: null,
  in_reply_to_id: null,
  in_reply_to_uri: null,
  renote_id: null,
  raw_json: null,
  is_local: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
} as unknown as PostRecord;

const serializedUser = serializeUser(actor, {
  followers: 10,
  following: 20,
  notes: 30,
});

describe("misskey serializers (property)", () => {
  it("maps every server visibility to Misskey's vocabulary", () => {
    fc.assert(
      fc.property(fc.constantFrom(...VISIBILITIES), (visibility) => {
        const note = serializeNote(
          { ...basePost, visibility } as PostRecord,
          serializedUser,
        );
        expect(note.visibility).toBe(misskeyVisibility(visibility));
        expect(MISSKEY_VISIBILITIES).toContain(note.visibility);
      }),
    );
  });

  it("keeps note text and ids and always serializes to JSON", () => {
    fc.assert(
      fc.property(fc.string(), (contentSource) => {
        const note = serializeNote(
          { ...basePost, content_source: contentSource } as PostRecord,
          serializedUser,
        );
        expect(note.id).toBe(basePost.id);
        expect(note.userId).toBe(basePost.actor_id);
        expect(note.text).toBe(contentSource === "" ? null : contentSource);
        expect(() => JSON.stringify(note)).not.toThrow();
      }),
    );
  });

  it("keeps arbitrary reaction and renote counts", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 10_000 }),
        fc.nat({ max: 10_000 }),
        fc.nat({ max: 10_000 }),
        (reactionCount, renoteCount, repliesCount) => {
          const note = serializeNote(basePost, serializedUser, {
            reactionCount,
            renoteCount,
            repliesCount,
          });
          expect(note.reactionCount).toBe(reactionCount);
          expect(note.renoteCount).toBe(renoteCount);
          expect(note.repliesCount).toBe(repliesCount);
        },
      ),
    );
  });
});
