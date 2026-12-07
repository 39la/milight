import type { Context } from "hono";
import { html } from "hono/html";

import type { AppEnv } from "../types.ts";
import { layout } from "./layout.ts";

export function renderProfile(
  c: Context<AppEnv>,
  origin: string,
  user: { username: string; display_name: string; bio: string },
) {
  const name = user.display_name || user.username;
  const handle = `@${user.username}@${new URL(origin).host}`;
  return c.html(
    layout(
      name,
      html`<h1>${name}</h1>
        <p><code>${handle}</code></p>
        <p>${user.bio}</p>
        <p>
          <a href="/users/${encodeURIComponent(user.username)}"
            >ActivityPub actor</a
          >
        </p>`,
    ),
  );
}
