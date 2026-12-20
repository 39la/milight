import { Hono } from "hono";

import { loadAccountCounts } from "../../domain/accounts.ts";
import { loadActorEmojis } from "../../domain/views.ts";
import { mastodonError } from "../../api/mastodon/errors.ts";
import { presentAccount } from "../../api/mastodon/present.ts";
import {
  serializeCredentialSource,
  serializeRelationship,
} from "../../api/mastodon/serializers.ts";
import { loadRelationship } from "../../domain/views.ts";
import {
  findActorById,
  findLocalActorByUsername,
  updateActorProfile,
  type ActorRecord,
} from "../../db/tables/actors.ts";
import {
  findFollowBetween,
  listFollowerActors,
  listFollowingActors,
} from "../../db/tables/follows.ts";
import { listAnnouncesByActors } from "../../db/tables/announces.ts";
import { listPostsByActor } from "../../db/tables/posts.ts";
import {
  findUserByUsername,
  updateUserProfile,
} from "../../db/tables/users.ts";
import { ensureLocalActor } from "../../domain/actors.ts";
import { followActor, unfollowActor } from "../../domain/interactions.ts";
import { sendActorUpdate } from "../../ap/outbound.ts";
import { authenticateRequest } from "../../lib/token-auth.ts";
import { readRequestObject } from "../../lib/http.ts";
import { mastodonAccountUpdateSchema } from "../../api/mastodon/schemas.ts";
import { validate } from "../../api/validation.ts";
import { resolveOrigin } from "../../lib/origin.ts";
import { requestBackground } from "../../lib/background.ts";
import type { AppEnv } from "../../types.ts";
import {
  optionalViewer,
  pageIds,
  pageOptions,
  presentAccounts,
  presentAnnounceEntries,
  renderStatuses,
  requireFollow,
  requireUser,
  resolveActor,
} from "./shared.ts";

/** `/api/v1/accounts/*`. */
export const accountsRoutes = new Hono<AppEnv>();

async function resolveAccount(
  db: D1Database,
  origin: string,
  idOrUsername: string,
): Promise<{
  actor: ActorRecord;
  counts: Awaited<ReturnType<typeof loadAccountCounts>>;
  emojis: Record<string, string>;
} | null> {
  let actor: ActorRecord | null = await findActorById(db, idOrUsername);
  if (actor == null) {
    const user = await findUserByUsername(db, idOrUsername);
    if (user != null) {
      actor = await ensureLocalActor(db, user, origin);
    }
  }
  if (actor == null) return null;
  return {
    actor,
    counts: await loadAccountCounts(db, actor.id),
    emojis: await loadActorEmojis(db, actor),
  };
}

accountsRoutes.get("/verify_credentials", async (c) => {
  const session = await authenticateRequest(c);
  if (session == null) {
    c.header("WWW-Authenticate", 'Bearer realm="Mastodon"');
    return mastodonError(
      c,
      "invalid_token",
      "The access token is invalid",
      401,
    );
  }

  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await ensureLocalActor(c.env.DB, session.user, origin);
  return c.json({
    ...presentAccount(
      {
        actor,
        counts: await loadAccountCounts(c.env.DB, actor.id),
        emojis: await loadActorEmojis(c.env.DB, actor),
      },
      origin,
    ),
    source: serializeCredentialSource(actor),
  });
});

accountsRoutes.get("/lookup", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const raw = (c.req.query("acct") ?? "").trim().replace(/^@/, "");
  if (raw === "")
    return mastodonError(c, "invalid_request", "acct is required", 400);

  const [username, domain] = raw.split("@");
  if (domain != null && domain !== new URL(origin).host) {
    // Fetching an unknown remote account requires a signed-in caller.
    const session = await authenticateRequest(c);
    if (session == null || username == null || username === "") {
      return mastodonError(c, "not_found", "account not found", 404);
    }
    const { resolveRemoteActorByAcct } = await import("../../ap/resolve.ts");
    const remote = await resolveRemoteActorByAcct(
      c.env,
      origin,
      username,
      domain,
    );
    if (remote == null) {
      return mastodonError(c, "not_found", "account not found", 404);
    }
    return c.json(
      presentAccount(
        {
          actor: remote,
          counts: await loadAccountCounts(c.env.DB, remote.id),
          emojis: await loadActorEmojis(c.env.DB, remote),
        },
        origin,
      ),
    );
  }

  let actor = await findLocalActorByUsername(c.env.DB, username ?? "");
  if (actor == null) {
    const user = await findUserByUsername(c.env.DB, username ?? "");
    if (user != null) actor = await ensureLocalActor(c.env.DB, user, origin);
  }
  if (actor == null)
    return mastodonError(c, "not_found", "account not found", 404);

  return c.json(
    presentAccount(
      {
        actor,
        counts: await loadAccountCounts(c.env.DB, actor.id),
        emojis: await loadActorEmojis(c.env.DB, actor),
      },
      origin,
    ),
  );
});

accountsRoutes.get("/relationships", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;

  const requested = [
    ...(c.req.queries("id[]") ?? []),
    ...(c.req.queries("id") ?? []),
  ];
  if (requested.length === 0) return c.json([]);

  const rows = await Promise.all(
    requested.map(async (id) => {
      const view = await loadRelationship(
        c.env.DB,
        auth.user.id,
        auth.actor.id,
        id,
      );
      return view == null ? null : serializeRelationship(view);
    }),
  );
  return c.json(rows.filter((row) => row != null));
});

accountsRoutes.patch("/update_credentials", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;

  // TODO: only display_name and note are applied; avatar, header, bot,
  // locked, and fields are ignored.
  const values = await readRequestObject(c);
  const parsed = validate(mastodonAccountUpdateSchema, values);
  if (!parsed.ok) {
    return mastodonError(c, "invalid_request", parsed.message, 422);
  }
  const displayName = parsed.value.display_name?.trim() || undefined;
  const note = parsed.value.note?.trim() || undefined;
  const now = new Date().toISOString();

  const user = await updateUserProfile(c.env.DB, auth.user.id, {
    displayName: displayName ?? undefined,
    bio: note ?? undefined,
    now,
  });
  if (user == null)
    return mastodonError(c, "internal_error", "failed to update", 500);
  await updateActorProfile(c.env.DB, auth.actor.id, {
    name: displayName ?? undefined,
    summary: note ?? undefined,
    now,
  });

  const actor = await findActorById(c.env.DB, auth.actor.id);
  if (actor == null)
    return mastodonError(c, "internal_error", "failed to update", 500);
  await requestBackground(c)(
    () => sendActorUpdate(c.env, auth.origin, user, actor),
    "actor update delivery",
  );
  return c.json(
    presentAccount(
      {
        actor,
        counts: await loadAccountCounts(c.env.DB, actor.id),
        emojis: await loadActorEmojis(c.env.DB, actor),
      },
      auth.origin,
    ),
  );
});

accountsRoutes.get("/:id/followers", async (c) => {
  // TODO: follow-list visibility settings are not enforced on this facade.
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await resolveActor(c, c.req.param("id") ?? "");
  if (actor == null)
    return mastodonError(c, "not_found", "account not found", 404);

  const ids = await listFollowerActors(c.env.DB, actor.id, 500);
  return c.json(
    await presentAccounts(c.env.DB, origin, pageIds(ids, pageOptions(c))),
  );
});

accountsRoutes.get("/:id/following", async (c) => {
  // TODO: follow-list visibility settings are not enforced on this facade.
  const origin = resolveOrigin(c.env, c.req.raw);
  const actor = await resolveActor(c, c.req.param("id") ?? "");
  if (actor == null)
    return mastodonError(c, "not_found", "account not found", 404);

  const ids = await listFollowingActors(c.env.DB, actor.id, 500);
  return c.json(
    await presentAccounts(c.env.DB, origin, pageIds(ids, pageOptions(c))),
  );
});

accountsRoutes.get("/:id", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const resolved = await resolveAccount(
    c.env.DB,
    origin,
    c.req.param("id") ?? "",
  );
  if (resolved == null)
    return mastodonError(c, "not_found", "account not found", 404);
  return c.json(presentAccount(resolved, origin));
});

accountsRoutes.get("/:id/statuses", async (c) => {
  const origin = resolveOrigin(c.env, c.req.raw);
  const resolved = await resolveAccount(
    c.env.DB,
    origin,
    c.req.param("id") ?? "",
  );
  if (resolved == null)
    return mastodonError(c, "not_found", "account not found", 404);

  const viewer = await optionalViewer(c);
  const isOwner = viewer.actorId === resolved.actor.id;
  const isFollower =
    viewer.actorId != null &&
    (await findFollowBetween(c.env.DB, viewer.actorId, resolved.actor.id))
      ?.state === "accepted";
  const visibilities = isOwner
    ? ["public", "unlisted", "followers", "direct"]
    : isFollower
      ? ["public", "unlisted", "followers"]
      : ["public", "unlisted"];

  const options = pageOptions(c);
  const [posts, announces] = await Promise.all([
    listPostsByActor(c.env.DB, resolved.actor.id, { ...options, visibilities }),
    listAnnouncesByActors(c.env.DB, [resolved.actor.id], options),
  ]);
  const statuses = await renderStatuses(c, posts, viewer, origin);
  const boosts = await presentAnnounceEntries(
    c.env.DB,
    origin,
    announces,
    viewer,
  );
  return c.json(
    [...statuses, ...boosts.filter((item) => item != null)].sort((a, b) =>
      String((a as { id: string }).id) < String((b as { id: string }).id)
        ? 1
        : -1,
    ),
  );
});

accountsRoutes.post("/:id/follow", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireFollow(c, auth.session);
  if (denied != null) return denied;

  const target = await resolveActor(c, c.req.param("id") ?? "");
  if (target == null)
    return mastodonError(c, "not_found", "account not found", 404);
  if (target.id === auth.actor.id) {
    return mastodonError(c, "invalid_request", "cannot follow yourself", 422);
  }

  await followActor(c.env, auth.origin, auth.user, auth.actor, target);
  return c.json(await relationshipResponse(c, auth, target.id));
});

accountsRoutes.post("/:id/unfollow", async (c) => {
  const auth = await requireUser(c);
  if (auth instanceof Response) return auth;
  const denied = requireFollow(c, auth.session);
  if (denied != null) return denied;

  const target = await resolveActor(c, c.req.param("id") ?? "");
  if (target == null)
    return mastodonError(c, "not_found", "account not found", 404);

  await unfollowActor(c.env, auth.origin, auth.user, auth.actor, target);
  return c.json(await relationshipResponse(c, auth, target.id));
});

async function relationshipResponse(
  c: import("hono").Context<import("../../types.ts").AppEnv>,
  auth: {
    user: import("../../db/tables/users.ts").UserRecord;
    actor: import("../../db/tables/actors.ts").ActorRecord;
  },
  targetId: string,
): Promise<Record<string, unknown> | null> {
  const view = await loadRelationship(
    c.env.DB,
    auth.user.id,
    auth.actor.id,
    targetId,
  );
  return view == null ? null : serializeRelationship(view);
}
