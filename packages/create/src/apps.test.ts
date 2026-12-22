import { createVerify, generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { appJwt, installationId } from "./apps.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString()) as Record<
    string,
    unknown
  >;
}

describe("appJwt", () => {
  it("is an RS256 JWT for the app, valid for under ten minutes", () => {
    const now = Date.UTC(2026, 11, 17);
    const [header = "", payload = "", signature = ""] = appJwt(
      101,
      privateKey,
      now,
    ).split(".");
    expect(decode(header)).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = decode(payload);
    expect(claims["iss"]).toBe("101");
    expect(Number(claims["exp"]) - Number(claims["iat"])).toBeLessThanOrEqual(
      600,
    );
    const ok = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, Buffer.from(signature, "base64url"));
    expect(ok).toBe(true);
  });
});

describe("installationId", () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    delete process.env["GITHUB_API_URL"];
  });

  async function serve(installed: string[]): Promise<string[]> {
    const seen: string[] = [];
    server = createServer((req, res) => {
      seen.push(`${req.url ?? ""} ${req.headers.authorization ?? ""}`);
      const repo = /^\/repos\/(.+)\/installation$/.exec(req.url ?? "")?.[1];
      res.writeHead(repo !== undefined && installed.includes(repo) ? 200 : 404);
      res.end(JSON.stringify({ id: 99 }));
    });
    await new Promise<void>((done) => server?.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    process.env["GITHUB_API_URL"] = `http://127.0.0.1:${String(port)}`;
    return seen;
  }

  it("asks as the app and answers the installation's id, if the repo has it", async () => {
    const seen = await serve(["ada/demo"]);
    const app = { id: 7, pem: privateKey };
    expect(await installationId(app, "ada/demo")).toBe(99);
    expect(await installationId(app, "ada/other")).toBeUndefined();
    expect(seen[0]).toMatch(/^\/repos\/ada\/demo\/installation Bearer ey/);
  });
});
