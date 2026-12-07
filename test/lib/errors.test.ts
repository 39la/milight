import { describe, expect, it } from "vite-plus/test";

import {
  AppError,
  describeError,
  errorBody,
  errorNamespaceForPath,
  notFoundDescription,
} from "../../src/lib/errors.ts";

const REQUEST_ID = "00000000-0000-4000-8000-000000000000";

describe("errorNamespaceForPath", () => {
  it("maps Mastodon namespaces", () => {
    expect(errorNamespaceForPath("/api/v1")).toBe("mastodon");
    expect(errorNamespaceForPath("/api/v1/statuses/1")).toBe("mastodon");
    expect(errorNamespaceForPath("/api/v2")).toBe("mastodon");
    expect(errorNamespaceForPath("/api/v2/media")).toBe("mastodon");
  });

  it("maps the rest of /api to Misskey", () => {
    expect(errorNamespaceForPath("/api")).toBe("misskey");
    expect(errorNamespaceForPath("/api/notes/show")).toBe("misskey");
    expect(errorNamespaceForPath("/api/miauth/x/check")).toBe("misskey");
  });

  it("maps operator, OAuth, and generic paths", () => {
    expect(errorNamespaceForPath("/admin/unknown")).toBe("admin");
    expect(errorNamespaceForPath("/oauth/token")).toBe("oauth");
    expect(
      errorNamespaceForPath("/.well-known/oauth-authorization-server"),
    ).toBe("oauth");
    expect(errorNamespaceForPath("/users/alice")).toBe("generic");
  });
});

describe("describeError", () => {
  it("keeps client-error messages", () => {
    expect(
      describeError(new AppError(400, "invalid_request", "bad input")),
    ).toEqual({
      status: 400,
      code: "invalid_request",
      message: "bad input",
    });
  });

  it("masks server-error messages", () => {
    expect(
      describeError(new AppError(500, "internal_error", "database exploded")),
    ).toEqual({
      status: 500,
      code: "internal_error",
      message: "internal server error",
    });
  });

  it("treats unknown values as internal errors", () => {
    expect(describeError(new Error("boom"))).toEqual({
      status: 500,
      code: "internal_error",
      message: "internal server error",
    });
    expect(describeError("boom")).toEqual({
      status: 500,
      code: "internal_error",
      message: "internal server error",
    });
  });
});

describe("errorBody", () => {
  it("uses the flat Mastodon shape", () => {
    expect(
      errorBody(
        "mastodon",
        { status: 404, code: "not_found", message: "not found" },
        REQUEST_ID,
      ),
    ).toEqual({ error: "not found" });
  });

  it("uses the Misskey shape with the request id", () => {
    expect(
      errorBody(
        "misskey",
        {
          status: 404,
          code: "NO_SUCH_ENDPOINT",
          message: "No such endpoint.",
        },
        REQUEST_ID,
      ),
    ).toEqual({
      error: {
        code: "NO_SUCH_ENDPOINT",
        message: "No such endpoint.",
        id: REQUEST_ID,
      },
    });
  });

  it("uses the OAuth shape and maps 5xx to server_error", () => {
    expect(
      errorBody(
        "oauth",
        {
          status: 500,
          code: "internal_error",
          message: "internal server error",
        },
        REQUEST_ID,
      ),
    ).toEqual({
      error: "server_error",
      error_description: "internal server error",
    });
    expect(
      errorBody(
        "oauth",
        {
          status: 501,
          code: "temporarily_unavailable",
          message: "not yet",
        },
        REQUEST_ID,
      ),
    ).toEqual({
      error: "temporarily_unavailable",
      error_description: "not yet",
    });
  });
});

describe("notFoundDescription", () => {
  it("uses the Misskey endpoint code", () => {
    expect(notFoundDescription("misskey")).toEqual({
      status: 404,
      code: "NO_SUCH_ENDPOINT",
      message: "No such endpoint.",
    });
  });

  it("uses a plain not_found for other namespaces", () => {
    expect(notFoundDescription("mastodon")).toEqual({
      status: 404,
      code: "not_found",
      message: "not_found",
    });
  });
});
