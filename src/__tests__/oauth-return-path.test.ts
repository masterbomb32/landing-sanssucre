import { describe, expect, it } from "vitest";
import { oauthReturnPath } from "@/lib/oauth-return-path";

describe("oauthReturnPath", () => {
  it("keeps a local consent path with its query", () => {
    expect(oauthReturnPath("/.lovable/oauth/consent?authorization_id=abc")).toBe(
      "/.lovable/oauth/consent?authorization_id=abc",
    );
  });
  it("rejects external and malformed targets", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example/", "admin", undefined, "/a\nb"]) {
      expect(oauthReturnPath(bad)).toBe("/");
    }
  });
});
