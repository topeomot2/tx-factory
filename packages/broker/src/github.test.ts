import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  appJwt,
  createGitHub,
  GitHubError,
  TOKEN_PERMISSIONS,
  type Fetch,
} from "./github.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const NOW = Date.parse("2026-12-19T12:00:00Z");

function decode(part: string | undefined): unknown {
  return JSON.parse(Buffer.from(part ?? "", "base64url").toString());
}

describe("appJwt", () => {
  it("is an RS256 JWT for the app, signed with its key", () => {
    const jwt = appJwt("123", privateKey, NOW);
    const [header, payload, signature] = jwt.split(".");
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    const now = NOW / 1000;
    expect(decode(payload)).toEqual({
      iat: now - 60,
      exp: now + 540,
      iss: "123",
    });
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${header ?? ""}.${payload ?? ""}`);
    expect(
      verifier.verify(publicKey, Buffer.from(signature ?? "", "base64url")),
    ).toBe(true);
  });
});

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(reply: (url: string) => Response): {
  fetch: Fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  return {
    calls,
    fetch: (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      calls.push({ url, init });
      return Promise.resolve(reply(url));
    },
  };
}

const tokenReply = (expiresAt: string) =>
  Response.json({ token: "ghs_installation", expires_at: expiresAt });

function client(fetch: Fetch, now: () => number = () => NOW) {
  return createGitHub({
    appId: "123",
    installationId: "456",
    privateKey,
    repo: "o/r",
    apiUrl: "https://api.test",
    fetch,
    now,
  });
}

describe("createGitHub", () => {
  it("asks for a token scoped to the one repository and the broker's permissions", async () => {
    const fake = fakeFetch(() => tokenReply("2026-12-19T13:00:00Z"));
    expect(await client(fake.fetch).token()).toBe("ghs_installation");
    const call = fake.calls[0];
    expect(call?.url).toBe(
      "https://api.test/app/installations/456/access_tokens",
    );
    expect(call?.init?.method).toBe("POST");
    expect(
      JSON.parse(typeof call?.init?.body === "string" ? call.init.body : ""),
    ).toEqual({
      repositories: ["r"],
      permissions: TOKEN_PERMISSIONS,
    });
    const headers = new Headers(call?.init?.headers);
    expect(headers.get("authorization")).toMatch(
      /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/,
    );
  });

  it("never asks for workflow or administration permissions", () => {
    expect(Object.keys(TOKEN_PERMISSIONS).sort()).toEqual([
      "checks",
      "contents",
      "issues",
      "metadata",
      "pull_requests",
    ]);
  });

  it("reuses a token until 5 minutes before it expires", async () => {
    let now = NOW;
    const fake = fakeFetch(() => tokenReply("2026-12-19T13:00:00Z"));
    const github = client(fake.fetch, () => now);
    await github.token();
    now = Date.parse("2026-12-19T12:54:00Z");
    await github.token();
    expect(fake.calls).toHaveLength(1);
    now = Date.parse("2026-12-19T12:55:00Z");
    await github.token();
    expect(fake.calls).toHaveLength(2);
  });

  it("fails clearly when GitHub refuses the token", async () => {
    const fake = fakeFetch(() => new Response("no", { status: 401 }));
    await expect(client(fake.fetch).token()).rejects.toThrow(
      new GitHubError(401, "could not get an installation token (401)"),
    );
  });

  it("fails when GitHub's reply has no token", async () => {
    const fake = fakeFetch(() => Response.json({}));
    await expect(client(fake.fetch).token()).rejects.toThrow(
      "GitHub sent no installation token",
    );
  });

  it("calls the REST API with the installation token", async () => {
    const fake = fakeFetch((url) =>
      url.endsWith("access_tokens")
        ? tokenReply("2026-12-19T13:00:00Z")
        : Response.json({ number: 5 }),
    );
    expect(
      await client(fake.fetch).rest("POST", "/repos/o/r/pulls", { title: "t" }),
    ).toEqual({
      number: 5,
    });
    const call = fake.calls[1];
    expect(call?.url).toBe("https://api.test/repos/o/r/pulls");
    expect(call?.init?.method).toBe("POST");
    expect(call?.init?.body).toBe('{"title":"t"}');
    expect(new Headers(call?.init?.headers).get("authorization")).toBe(
      "Bearer ghs_installation",
    );
  });

  it("sends no body when there is none, and reads an empty reply as null", async () => {
    const fake = fakeFetch((url) =>
      url.endsWith("access_tokens")
        ? tokenReply("2026-12-19T13:00:00Z")
        : new Response(null, { status: 204 }),
    );
    expect(await client(fake.fetch).rest("DELETE", "/x")).toBeNull();
    expect(fake.calls[1]?.init?.body).toBeUndefined();
  });

  it("throws GitHub's message and status on an error", async () => {
    const fake = fakeFetch((url) =>
      url.endsWith("access_tokens")
        ? tokenReply("2026-12-19T13:00:00Z")
        : Response.json(
            { message: "Head branch was modified" },
            { status: 409 },
          ),
    );
    const error = await client(fake.fetch)
      .rest("PUT", "/x")
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect(error).toMatchObject({
      status: 409,
      message: "Head branch was modified",
    });
  });

  it("names the status when GitHub sends no message", async () => {
    const fake = fakeFetch((url) =>
      url.endsWith("access_tokens")
        ? tokenReply("2026-12-19T13:00:00Z")
        : Response.json({}, { status: 500 }),
    );
    await expect(client(fake.fetch).rest("GET", "/x")).rejects.toThrow(
      "GitHub said 500",
    );
  });
});
