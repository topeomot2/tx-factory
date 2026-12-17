import { describe, expect, it } from "vitest";
import { parseScopes, probe } from "./gh.ts";

describe("parseScopes", () => {
  it("keeps scopes that contain a colon whole", () => {
    const response = [
      "HTTP/2.0 200 OK",
      "X-Accepted-Oauth-Scopes: ",
      "X-Oauth-Scopes: gist, read:org, read:packages, repo, workflow",
      "",
      "{}",
    ].join("\r\n");
    expect(parseScopes(response)).toEqual([
      "gist",
      "read:org",
      "read:packages",
      "repo",
      "workflow",
    ]);
  });

  it("is empty when the token has no classic scopes", () => {
    expect(parseScopes("HTTP/2.0 200 OK\nX-Oauth-Scopes: \n")).toEqual([]);
    expect(parseScopes("HTTP/2.0 200 OK\n")).toEqual([]);
  });
});

describe("probe", () => {
  it("tells a missing command from one that runs", () => {
    expect(probe("tx-factory-no-such-command")).toEqual({ state: "missing" });
    expect(probe("node")).toMatchObject({ state: "ok" });
  });
});
