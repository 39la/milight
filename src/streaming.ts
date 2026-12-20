import { DurableObject } from "cloudflare:workers";
import type { Channels } from "misskey-js";

import type {
  MisskeyNote,
  MisskeyNotification,
} from "./api/misskey/serializers.ts";
import { listFollowBetweenIds } from "./db/tables/follows.ts";
import type { Env } from "./env.ts";
import {
  isStreamingKind,
  type StreamingKind,
  verifyStreamingTicket,
} from "./lib/stream-ticket.ts";

/** Extract the payload of one `Channels` event handler. */
type ChannelEventPayload<T> = T extends (payload: infer P) => void ? P : never;
type MainNotification = ChannelEventPayload<
  Channels["main"]["events"]["notification"]
>;
type MainMention = ChannelEventPayload<Channels["main"]["events"]["mention"]>;
type TimelineNote = ChannelEventPayload<
  Channels["homeTimeline"]["events"]["note"]
>;
/** The superset of timeline params the hub understands. */
type TimelineParams = Channels["localTimeline"]["params"];

/**
 * Realtime fan-out for both facades.
 *
 * One instance (`idFromName("hub")`) holds every WebSocket. The worker validates
 * the access token before forwarding here, so this class trusts the
 * `x-stream-*` headers it receives.
 */

interface PublishPayload {
  noteId: string;
  /** Serialized Mastodon status for `event: update`; null for unsupported events. */
  mastodon: Record<string, unknown> | null;
  /** Serialized Misskey note for channel events. */
  misskey: MisskeyNote;
  actorId: string;
  replyToActorId: string | null;
  visibility: string;
  isLocal: boolean;
}

interface NotificationPayload {
  userId: string;
  type: string;
  /** Serialized Misskey notification for `main`, when representable. */
  notification: MisskeyNotification | null;
  note: MisskeyNote | null;
  /** Serialized Mastodon notification for the `user` stream, when representable. */
  mastodon: Record<string, unknown> | null;
}

interface Session {
  kind: StreamingKind;
  actorId: string | null;
  ws: WebSocket;
  /** Channel name → connection params (`withRenotes`, `withReplies`, …). */
  channels: Map<string, TimelineParams>;
  /** Client connection id → channel name, for targeted disconnects. */
  connectionChannels: Map<string, string>;
}

export class StreamingHub extends DurableObject<Env> {
  private sessions = new Set<Session>();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/publish")) return await this.publish(request);
    if (url.pathname.endsWith("/notify")) return await this.notify(request);
    return await this.handleConnect(request);
  }

  private async handleConnect(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }

    const kindHeader = request.headers.get("x-stream-kind");
    if (kindHeader != null && !isStreamingKind(kindHeader)) {
      return new Response("invalid stream kind", { status: 400 });
    }
    const kind: StreamingKind = kindHeader ?? "mastodon-public";

    let actorId: string | null = null;
    const ticket = request.headers.get("x-stream-ticket");
    if (ticket != null) {
      const userKek = this.env.USER_KEK;
      if (userKek == null) {
        return new Response("streaming is not configured", { status: 500 });
      }
      const verified = await verifyStreamingTicket(userKek, ticket, kind);
      if (verified == null) {
        return new Response("invalid streaming ticket", { status: 403 });
      }
      actorId = verified.actorId;
    }

    const pair = new WebSocketPair();
    const client = pair[0] as WebSocket;
    const server = pair[1] as WebSocket;
    server.accept();

    const session: Session = {
      kind,
      actorId,
      ws: server,
      channels: new Map(),
      connectionChannels: new Map(),
    };
    this.sessions.add(session);

    server.addEventListener("message", (event) => {
      this.onClientMessage(session, event.data);
    });
    const close = () => this.sessions.delete(session);
    server.addEventListener("close", close);
    server.addEventListener("error", close);

    if (session.kind === "misskey") {
      // Misskey negotiates channels with messages after the upgrade.
      this.send(session, { type: "hello" });
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  private onClientMessage(session: Session, data: unknown): void {
    if (typeof data !== "string") return;
    let message: {
      type?: string;
      body?: {
        channel?: string;
        id?: string;
        params?: Record<string, unknown>;
      };
    };
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message.type === "ping") {
      this.send(session, { type: "pong", body: {} });
      return;
    }
    if (message.type === "connect" && message.body?.id != null) {
      const channel = message.body.channel ?? "main";
      session.channels.set(channel, timelineParams(message.body.params));
      session.connectionChannels.set(message.body.id, channel);
      this.send(session, {
        type: "connected",
        body: { id: message.body.id },
      });
      return;
    }
    if (message.type === "disconnect" && message.body?.id != null) {
      const channel = session.connectionChannels.get(message.body.id);
      if (channel == null) return;
      session.connectionChannels.delete(message.body.id);
      const stillUsed = [...session.connectionChannels.values()].includes(
        channel,
      );
      if (!stillUsed) session.channels.delete(channel);
    }
  }

  // TODO: delete, direct, list, and hashtag streams are not implemented.
  private async publish(request: Request): Promise<Response> {
    const payload = (await request.json()) as PublishPayload;
    const followers = await listFollowBetweenIds(this.env.DB, payload.actorId);

    for (const session of this.sessions) {
      if (session.kind === "misskey") {
        this.publishMisskey(session, payload, followers);
      } else {
        this.publishMastodon(session, payload, followers);
      }
    }
    return new Response(null, { status: 202 });
  }

  private publishMisskey(
    session: Session,
    payload: PublishPayload,
    followers: Set<string>,
  ): void {
    // `direct` is self-only. Everything else reaches followers/self for home,
    // and only `public` reaches the public channels.
    const self = session.actorId === payload.actorId;
    const follower = session.actorId != null && followers.has(session.actorId);
    const home =
      self ||
      (follower &&
        (payload.visibility === "public" ||
          payload.visibility === "unlisted" ||
          payload.visibility === "followers"));
    const isPublic = payload.visibility === "public";

    for (const [channel, params] of session.channels) {
      const deliver =
        (channel === "homeTimeline" || channel === "main") && home
          ? true
          : channel === "localTimeline"
            ? isPublic && payload.isLocal
            : channel === "globalTimeline"
              ? isPublic
              : channel === "hybridTimeline"
                ? session.actorId != null &&
                  isPublic &&
                  (payload.isLocal || home)
                : false;
      if (!deliver) continue;
      if (!matchesChannelParams(payload, session.actorId, params)) continue;

      const note: TimelineNote = payload.misskey;
      this.send(session, {
        type: "channel",
        body: { id: channel, type: "note", body: note },
      });
    }
  }

  private async notify(request: Request): Promise<Response> {
    const payload = (await request.json()) as NotificationPayload;
    for (const session of this.sessions) {
      if (session.actorId !== payload.userId) continue;

      if (session.kind === "mastodon-user") {
        if (payload.mastodon != null) {
          this.send(session, {
            event: "notification",
            payload: JSON.stringify(payload.mastodon),
          });
        }
        continue;
      }
      if (session.kind !== "misskey") continue;
      if (payload.notification == null) continue;
      if (!session.channels.has("main")) continue;

      const notification: MainNotification = payload.notification;
      this.send(session, {
        type: "channel",
        body: {
          id: "main",
          type: "notification",
          body: notification,
        },
      });
      if (payload.type === "mention" && payload.note != null) {
        const mention: MainMention = payload.note;
        this.send(session, {
          type: "channel",
          body: { id: "main", type: "mention", body: mention },
        });
      }
    }
    return new Response(null, { status: 202 });
  }

  private publishMastodon(
    session: Session,
    payload: PublishPayload,
    followers: Set<string>,
  ): void {
    if (payload.mastodon == null) return;
    const self = session.actorId === payload.actorId;
    const follower = session.actorId != null && followers.has(session.actorId);
    const isPublic = payload.visibility === "public";
    const home =
      self ||
      (follower &&
        (payload.visibility === "public" ||
          payload.visibility === "unlisted" ||
          payload.visibility === "followers"));

    const deliver =
      session.kind === "mastodon-user"
        ? home
        : session.kind === "mastodon-local"
          ? isPublic && payload.isLocal
          : isPublic;

    if (deliver) {
      this.send(session, {
        event: "update",
        payload: JSON.stringify(payload.mastodon),
      });
    }
  }

  private send(session: Session, message: Record<string, unknown>): void {
    try {
      session.ws.send(JSON.stringify(message));
    } catch {
      this.sessions.delete(session);
    }
  }
}

/** Keep only the connection params this hub reads; JSON is untrusted. */
function timelineParams(value: unknown): TimelineParams {
  if (typeof value !== "object" || value == null) return {};
  const params = value as Record<string, unknown>;
  return {
    ...(typeof params.withRenotes === "boolean"
      ? { withRenotes: params.withRenotes }
      : {}),
    ...(typeof params.withReplies === "boolean"
      ? { withReplies: params.withReplies }
      : {}),
    ...(typeof params.withFiles === "boolean"
      ? { withFiles: params.withFiles }
      : {}),
  };
}

/**
 * Channel connection params from the client. Misskey's defaults are
 * `withRenotes: true`, `withReplies: false`, `withFiles: false`. Files are not
 * implemented, so `withFiles: true` currently matches nothing.
 */
function matchesChannelParams(
  payload: PublishPayload,
  sessionActorId: string | null,
  params: TimelineParams,
): boolean {
  const note = payload.misskey;
  const withRenotes = params.withRenotes !== false;
  const withReplies = params.withReplies === true;
  const withFiles = params.withFiles === true;

  if (withFiles) return false;

  if (!withRenotes && note.renoteId != null && note.text == null) {
    return false;
  }

  if (!withReplies && note.replyId != null) {
    const self = sessionActorId != null && payload.actorId === sessionActorId;
    const replyToViewer =
      sessionActorId != null && payload.replyToActorId === sessionActorId;
    const selfReply =
      payload.replyToActorId != null &&
      payload.replyToActorId === payload.actorId;
    if (!(self || replyToViewer || selfReply)) return false;
  }

  return true;
}
