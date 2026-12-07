import type { Context } from "hono";
import { html } from "hono/html";

import type { AppEnv } from "../types.ts";
import { layout } from "./layout.ts";

export function renderHome(c: Context<AppEnv>, name: string) {
  return c.html(
    layout(
      name,
      html`<h1>${name}</h1>
        <p>ActivityPub server running on Cloudflare Workers.</p>
        <ul>
          <li><a href="/health">Health</a></li>
          <li><a href="/.well-known/nodeinfo">NodeInfo</a></li>
        </ul>`,
    ),
  );
}
