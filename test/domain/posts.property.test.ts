import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import {
  PUBLIC_COLLECTION_URI,
  visibilityFromAudience,
} from "../../src/domain/posts.ts";

const VISIBILITIES = ["public", "unlisted", "followers", "direct"];

describe("visibilityFromAudience (property)", () => {
  it("always returns one of the four visibilities", () => {
    fc.assert(
      fc.property(
        fc.array(fc.webUrl()),
        fc.array(fc.webUrl()),
        fc.option(fc.webUrl(), { nil: null }),
        (to, cc, followers) => {
          expect(VISIBILITIES).toContain(
            visibilityFromAudience(to, cc, followers),
          );
        },
      ),
    );
  });

  it("gives the public collection priority", () => {
    fc.assert(
      fc.property(fc.array(fc.webUrl()), fc.array(fc.webUrl()), (to, cc) => {
        expect(
          visibilityFromAudience([PUBLIC_COLLECTION_URI, ...to], cc, null),
        ).toBe("public");
      }),
    );
  });

  it("maps a public cc to unlisted when to is not public", () => {
    fc.assert(
      fc.property(fc.array(fc.webUrl()), fc.array(fc.webUrl()), (to, cc) => {
        fc.pre(!to.includes(PUBLIC_COLLECTION_URI));
        expect(
          visibilityFromAudience(to, [PUBLIC_COLLECTION_URI, ...cc], null),
        ).toBe("unlisted");
      }),
    );
  });

  it("maps the followers collection to followers", () => {
    fc.assert(
      fc.property(fc.webUrl(), fc.array(fc.webUrl()), (followers, rest) => {
        fc.pre(followers !== PUBLIC_COLLECTION_URI);
        fc.pre(!rest.includes(PUBLIC_COLLECTION_URI));
        expect(
          visibilityFromAudience([followers, ...rest], [], followers),
        ).toBe("followers");
      }),
    );
  });

  it("maps anything else to direct", () => {
    fc.assert(
      fc.property(
        fc.array(fc.webUrl()),
        fc.array(fc.webUrl()),
        fc.option(fc.webUrl(), { nil: null }),
        (to, cc, followers) => {
          fc.pre(!to.includes(PUBLIC_COLLECTION_URI));
          fc.pre(!cc.includes(PUBLIC_COLLECTION_URI));
          fc.pre(
            followers == null ||
              (!to.includes(followers) && !cc.includes(followers)),
          );
          expect(visibilityFromAudience(to, cc, followers)).toBe("direct");
        },
      ),
    );
  });
});
