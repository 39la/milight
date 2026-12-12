import { Hono } from "hono";
import { ulid } from "ulid";

import { misskeyError } from "../../api/misskey/errors.ts";
import { presentInviteCode } from "../../api/misskey/present.ts";
import { MISSKEY_POLICIES } from "../../api/misskey/policies.ts";
import {
  inviteDeleteSchema,
  inviteListSchema,
} from "../../api/misskey/schemas.ts";
import { misskeyJson } from "../../api/misskey/validator.ts";
import {
  countInvitationsCreatedSince,
  createInvitation,
  deleteInvitationById,
  findInvitationById,
  listInvitationsByCreator,
} from "../../db/tables/invitations.ts";
import { parsePagination, readParams } from "../../api/misskey/params.ts";
import type { AppEnv } from "../../types.ts";
import { requireAuth, requireWriteScope, renderUsers } from "./shared.ts";

/** Misskey `invite/*` endpoints. */
export const inviteRoutes = new Hono<AppEnv>();

const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function generateInviteCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(13));
  return [...bytes]
    .map((byte) => INVITE_ALPHABET[byte % INVITE_ALPHABET.length])
    .join("");
}

function inviteWindowStart(): string {
  return new Date(
    Date.now() - MISSKEY_POLICIES.inviteLimitCycle * 60 * 1000,
  ).toISOString();
}

inviteRoutes.post("/invite/create", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  const denied = requireWriteScope(c, session);
  if (denied != null) return denied;
  if (!MISSKEY_POLICIES.canInvite) {
    return misskeyError(c, "PERMISSION_DENIED", "Permission denied.", 403);
  }

  const limit = MISSKEY_POLICIES.inviteLimit;
  if (limit > 0) {
    const count = await countInvitationsCreatedSince(
      c.env.DB,
      session.user.id,
      inviteWindowStart(),
    );
    if (count >= limit) {
      return misskeyError(
        c,
        "EXCEEDED_LIMIT_OF_CREATE_INVITE_CODE",
        "You have exceeded the limit for creating an invitation code.",
        400,
      );
    }
  }

  const now = new Date();
  const expiresAt =
    MISSKEY_POLICIES.inviteExpirationTime > 0
      ? new Date(
          now.getTime() + MISSKEY_POLICIES.inviteExpirationTime * 60 * 1000,
        ).toISOString()
      : null;
  const row = await createInvitation(c.env.DB, {
    id: ulid(),
    code: generateInviteCode(),
    createdById: session.user.id,
    createdAt: now.toISOString(),
    expiresAt,
  });
  const [createdBy] = await renderUsers(c, [session.user.id]);
  return c.json(presentInviteCode(row, createdBy ?? null));
});

inviteRoutes.post("/invite/limit", async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  if (!MISSKEY_POLICIES.canInvite) {
    return misskeyError(c, "PERMISSION_DENIED", "Permission denied.", 403);
  }
  if (MISSKEY_POLICIES.inviteLimit <= 0) {
    return c.json({ remaining: null });
  }
  const count = await countInvitationsCreatedSince(
    c.env.DB,
    session.user.id,
    inviteWindowStart(),
  );
  return c.json({
    remaining: Math.max(0, MISSKEY_POLICIES.inviteLimit - count),
  });
});

inviteRoutes.post("/invite/list", misskeyJson(inviteListSchema), async (c) => {
  const params = await readParams(c);
  const session = await requireAuth(c, params);
  if (session instanceof Response) return session;
  if (!MISSKEY_POLICIES.canInvite) {
    return misskeyError(c, "PERMISSION_DENIED", "Permission denied.", 403);
  }
  const rows = await listInvitationsByCreator(
    c.env.DB,
    session.user.id,
    parsePagination(params, 30, 100),
  );
  const userIds = [
    ...new Set(
      rows.flatMap((row) =>
        [row.created_by_id, row.used_by_id].flatMap((id) =>
          id == null ? [] : [id],
        ),
      ),
    ),
  ];
  const users = await renderUsers(c, userIds);
  const byId = new Map(users.map((user) => [String(user.id), user]));
  return c.json(
    rows.map((row) =>
      presentInviteCode(
        row,
        row.created_by_id == null
          ? null
          : (byId.get(row.created_by_id) ?? null),
        row.used_by_id == null ? null : (byId.get(row.used_by_id) ?? null),
      ),
    ),
  );
});

inviteRoutes.post(
  "/invite/delete",
  misskeyJson(inviteDeleteSchema),
  async (c) => {
    const params = await readParams(c);
    const session = await requireAuth(c, params);
    if (session instanceof Response) return session;
    const denied = requireWriteScope(c, session);
    if (denied != null) return denied;
    if (!MISSKEY_POLICIES.canInvite) {
      return misskeyError(c, "PERMISSION_DENIED", "Permission denied.", 403);
    }

    const row = await findInvitationById(
      c.env.DB,
      c.req.valid("json").inviteId,
    );
    if (row == null) {
      return misskeyError(
        c,
        "NO_SUCH_INVITE_CODE",
        "No such invite code.",
        404,
      );
    }
    if (row.created_by_id !== session.user.id) {
      return misskeyError(c, "ACCESS_DENIED", "Access denied.", 403);
    }
    if (row.used_at != null) {
      return misskeyError(
        c,
        "CAN_NOT_DELETE_INVITE_CODE",
        "You cannot delete this invite code.",
        400,
      );
    }
    await deleteInvitationById(c.env.DB, row.id);
    return c.body(null, 204);
  },
);
