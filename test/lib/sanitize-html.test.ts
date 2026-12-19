// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vite-plus/test";

import { sanitizeRemoteHtml } from "../../src/lib/html.ts";

describe("sanitizeRemoteHtml", () => {
  it("keeps safe formatting and http(s) links", () => {
    expect(
      sanitizeRemoteHtml(
        '<p>hello <a href="https://example.com/a" onclick="evil()">link</a></p>',
      ),
    ).toBe(
      '<p>hello <a href="https://example.com/a" rel="nofollow noopener noreferrer">link</a></p>',
    );
    expect(sanitizeRemoteHtml("<p>hi <b>there</b></p>")).toBe(
      "<p>hi <b>there</b></p>",
    );
  });

  it("removes scriptable elements with their content", () => {
    expect(
      sanitizeRemoteHtml(
        "<script>alert(1)</script><style>body{}</style><p>ok</p>",
      ),
    ).toBe("<p>ok</p>");
    expect(
      sanitizeRemoteHtml(
        '<!-- hi --><svg onload="evil()"><script>x</script></svg><iframe src="x"></iframe>',
      ),
    ).toBe("");
  });

  it("drops event handlers and unsafe URL schemes", () => {
    expect(
      sanitizeRemoteHtml(
        '<img src="https://cdn.test/a.png" onerror="alert(1)" alt="pic">',
      ),
    ).toBe('<img src="https://cdn.test/a.png" alt="pic">');
    expect(sanitizeRemoteHtml('<a href="javascript:alert(1)">x</a>')).toBe(
      "<a>x</a>",
    );
    expect(sanitizeRemoteHtml('<a href="data:text/html,boom">x</a>')).toBe(
      "<a>x</a>",
    );
    expect(sanitizeRemoteHtml('<img src="x" onerror="alert(1)">')).toBe("");
  });

  it("escapes raw markup delimiters in text", () => {
    expect(sanitizeRemoteHtml("&lt;script&gt;")).toBe("&lt;script&gt;");
    expect(sanitizeRemoteHtml("1 < 2 > 0")).toBe("1 &lt; 2 &gt; 0");
    expect(sanitizeRemoteHtml('<p title="<x>">ok</p>')).toBe("<p>ok</p>");
  });
});
