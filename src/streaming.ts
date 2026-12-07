import { DurableObject } from "cloudflare:workers";

import { listFollowBetweenIds } from "./db/follows.ts";
import type { Env } from "./env.ts";

/**
 * Realtime fan-out for both facades.
 *
 * One instance (`idFromName("hub")`) holds every WebSocket. The worker validates
 * the access token before forwarding here, so this class trusts the
 * `x-stream-*` headers it receives.
 */

interface PublishPayload {
  noteId: string;
  /** Serialized Mastodon status for `event: update`. */
  mastodon: Record<string, unknown>;
  /** Serialized Misskey note for channel events. */
  misskey: Record<string, unknown>;
  actorId: string;
  visibility: string;
  isLocal: boolean;
}

interface Session {
  kind: "mastodon-user" | "mastodon-public" | "mastodon-local" | "misskey";
  actorId: string | null;
  ws: WebSocket;
  channels: Set<string>;
}

export class StreamingHub extends DurableObject<Env> {
  private sessions = new Set<Session>();

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/publish")) return await this.publish(request);
    return await this.handleConnect(request);
  }

  private async handleConnect(request: Request): Promise<Response> {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected websocket", { status: 426 });
    }

    const pair = new WebSocketPair();
    const client = pair[0] as WebSocket;
    const server = pair[1] as WebSocket;
    server.accept();

    const session: Session = {
      kind: (request.headers.get("x-stream-kind") ??
        "mastodon-public") as Session["kind"],
      actorId: request.headers.get("x-stream-actor") || null,
      ws: server,
      channels: new Set(),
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
    let message: { type?: string; body?: { channel?: string; id?: string } };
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
      session.channels.add(message.body.channel ?? "main");
      this.send(session, {
        type: "connected",
        body: { id: message.body.id },
      });
      return;
    }
    if (message.type === "disconnect") {
      session.channels.clear();
    }
  }

  // TODO: only `update`/`note` events are delivered; delete, notification,
  // direct, list, and hashtag streams are not implemented.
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

    for (const channel of session.channels) {
      const deliver =
        (channel === "homeTimeline" || channel === "main") && home
          ? true
          : channel === "localTimeline"
            ? isPublic && payload.isLocal
            : channel === "globalTimeline"
              ? isPublic
              : channel === "hybridTimeline"
                ? isPublic && (payload.isLocal || home)
                : false;
      if (deliver) {
        this.send(session, {
          type: "channel",
          body: { id: channel, type: "note", body: payload.misskey },
        });
      }
    }
  }

  private publishMastodon(
    session: Session,
    payload: PublishPayload,
    followers: Set<string>,
  ): void {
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
