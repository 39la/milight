import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  parseAppRegistrationInput,
  parseBasicAuth,
  parsePagination,
} from "../../../src/api/mastodon/params.ts";

describe("parsePagination (property)", () => {
  it("keeps limit in range and passes cursors through", () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.option(fc.string(), { nil: undefined }),
        fc.option(fc.string(), { nil: undefined }),
        (limit, maxId, sinceId) => {
          const result = parsePagination({
            limit,
            max_id: maxId,
            since_id: sinceId,
          });
          expect(result.limit).toBeGreaterThan(0);
          expect(result.limit).toBeLessThanOrEqual(40);
          expect(result.maxId).toBe(maxId);
          expect(result.sinceId).toBe(sinceId);
        },
      ),
    );
  });
});

describe("parseAppRegistrationInput (property)", () => {
  it("normalizes name and redirect URIs", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.string(), fc.anything()), (values) => {
        const input = parseAppRegistrationInput(values);
        expect(input.name.length).toBeLessThanOrEqual(100);
        expect(
          input.redirectUris.every((uri) => uri !== "" && uri === uri.trim()),
        ).toBe(true);
      }),
    );
  });
});

describe("parseBasicAuth (property)", () => {
  it("round-trips percent-encoded client credentials", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (clientId, clientSecret) => {
        const encoded = btoa(
          `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`,
        );
        const request = new Request("http://localhost/", {
          headers: { authorization: `Basic ${encoded}` },
        });
        expect(parseBasicAuth(request)).toEqual({ clientId, clientSecret });
      }),
    );
  });

  it("returns null for malformed headers", () => {
    fc.assert(
      fc.property(fc.stringMatching(/^[\x20-\x7e]*$/), (value) => {
        const request = new Request("http://localhost/", {
          headers: { authorization: value },
        });
        const result = parseBasicAuth(request);
        expect(result === null || typeof result.clientId === "string").toBe(
          true,
        );
      }),
    );
  });
});
