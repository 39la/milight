import { html } from "hono/html";

/**
 * The only document layout the server renders.
 *
 * Server-side HTML is limited to the flows that OAuth, MiAuth, and WebAuthn
 * require. General application UI (timelines, settings, the composer) belongs
 * to a separate client and must not be added here.
 */
export function layout(title: string, body: unknown) {
  return html`<!doctype html>
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title}</title>
        <style>
          :root {
            color-scheme: light dark;
          }
          body {
            font-family: system-ui, sans-serif;
            line-height: 1.6;
            max-width: 42rem;
            margin: 3rem auto;
            padding: 0 1.5rem;
          }
          code {
            background: color-mix(in srgb, currentColor 12%, transparent);
            padding: 0.1em 0.35em;
            border-radius: 0.25rem;
          }
        </style>
      </head>
      <body>
        ${body}
      </body>
    </html>`;
}
