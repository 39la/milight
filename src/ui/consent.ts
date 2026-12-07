import type { Context } from "hono";
import { html } from "hono/html";
import type { ContentfulStatusCode } from "hono/utils/http-status";

import type { AppEnv } from "../types.ts";
import { layout } from "./layout.ts";

/**
 * Consent and result pages for OAuth and MiAuth.
 *
 * These are protocol UI: the authorization server must ask the resource owner
 * before issuing a token. They deliberately contain no application features.
 * Routes call the `render*` helpers; HTML never lives in a route file.
 */

export function renderOAuthConsent(
  c: Context<AppEnv>,
  props: {
    appName: string;
    username: string;
    scopes: readonly string[];
    action: string;
    handle: string;
  },
) {
  return c.html(
    layout(
      "Authorize",
      html`<h1>Authorize ${props.appName}</h1>
        <p>Signed in as <strong>@${props.username}</strong>.</p>
        <p>This application asks for:</p>
        <ul>
          ${props.scopes.map((scope) => html`<li><code>${scope}</code></li>`)}
        </ul>
        <form method="post" action="${props.action}">
          <input type="hidden" name="handle" value="${props.handle}" />
          <p>
            <button type="submit" name="action" value="allow">Allow</button>
            <button type="submit" name="action" value="deny">Deny</button>
          </p>
        </form>`,
    ),
  );
}

export function renderMiAuthConsent(
  c: Context<AppEnv>,
  props: {
    appName: string;
    username: string;
    scopes: readonly string[];
    sessionId: string;
  },
) {
  return c.html(
    layout(
      "Authorize",
      html`<h1>Authorize ${props.appName}</h1>
        <p>Signed in as <strong>@${props.username}</strong>.</p>
        <p>This application asks for:</p>
        <ul>
          ${props.scopes.map((scope) => html`<li><code>${scope}</code></li>`)}
        </ul>
        <form
          method="post"
          action="/miauth/${encodeURIComponent(props.sessionId)}"
        >
          <p>
            <button type="submit" name="action" value="allow">Allow</button>
            <button type="submit" name="action" value="deny">Deny</button>
          </p>
        </form>`,
    ),
  );
}

export function renderMessage(
  c: Context<AppEnv>,
  props: {
    title: string;
    message: string;
    details?: readonly (readonly [string, string])[];
    link?: { href: string; label: string };
  },
  status?: ContentfulStatusCode,
) {
  const page = layout(
    props.title,
    html`<h1>${props.title}</h1>
      <p>${props.message}</p>
      ${props.details?.map(
        ([name, value]) =>
          html`<p><strong>${name}</strong>: <code>${value}</code></p>`,
      )}
      ${
        props.link != null
          ? html`<p><a href="${props.link.href}">${props.link.label}</a></p>`
          : ""
      }`,
  );
  return status == null ? c.html(page) : c.html(page, status);
}
