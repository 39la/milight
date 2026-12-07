import fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";

import { parseConsentAction } from "../../src/lib/consent.ts";

describe("parseConsentAction (property)", () => {
  it("returns allow, deny, or null for any value", () => {
    fc.assert(
      fc.property(fc.anything(), (value) => {
        const action = parseConsentAction({ action: value });
        expect(action === null || action === "allow" || action === "deny").toBe(
          true,
        );
      }),
    );
  });

  it("accepts only the exact allow and deny strings", () => {
    expect(parseConsentAction({ action: "allow" })).toBe("allow");
    expect(parseConsentAction({ action: "deny" })).toBe("deny");
    expect(parseConsentAction({ action: "ALLOW" })).toBeNull();
    expect(parseConsentAction({ action: " allow " })).toBeNull();
    expect(parseConsentAction({})).toBeNull();
  });
});
