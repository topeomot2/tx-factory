import { describe, expect, it } from "vitest";
import { createRedactor } from "./redact.ts";

describe("redaction", () => {
  const redact = createRedactor(["broker-token-1", "broker-token-2"]);

  it("masks the tokens it knows, everywhere", () => {
    expect(redact("a broker-token-1 b broker-token-2 broker-token-1")).toBe(
      "a [redacted] b [redacted] [redacted]",
    );
  });

  it.each([
    `sk-ant-${"x".repeat(30)}`,
    `ghp_${"a1".repeat(18)}`,
    `github_pat_${"a1".repeat(20)}`,
    "AKIAABCDEFGHIJKLMNOP",
    "xoxb-1234567890-abc",
    "-----BEGIN RSA PRIVATE KEY-----\nMII\n-----END RSA PRIVATE KEY-----",
    "-----BEGIN PRIVATE KEY-----\ncut off here",
  ])("masks the shape of %s", (secret) => {
    expect(redact(`before ${secret}`)).toBe("before [redacted]");
  });

  it("leaves other text alone", () => {
    const text = "task-force sk-short AKIA and a sha 0123456789abcdef";
    expect(redact(text)).toBe(text);
  });
});
