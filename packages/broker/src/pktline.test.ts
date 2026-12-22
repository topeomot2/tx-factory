import { describe, expect, it } from "vitest";
import { parsePush, pktLine, rejectPushReply } from "./pktline.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const bytes = (text: string) => new TextEncoder().encode(text);

describe("parsePush", () => {
  it("reads every ref update up to the flush packet", () => {
    const body =
      pktLine(`${A} ${B} refs/heads/task/1\0report-status side-band-64k\n`) +
      pktLine(`${B} ${A} refs/heads/wip/1\n`) +
      "0000PACK....";
    expect(parsePush(bytes(body))).toEqual({
      ok: true,
      capabilities: ["report-status", "side-band-64k"],
      updates: [
        { oldSha: A, newSha: B, ref: "refs/heads/task/1" },
        { oldSha: B, newSha: A, ref: "refs/heads/wip/1" },
      ],
    });
  });

  it("skips shallow lines", () => {
    const body =
      pktLine(`shallow ${A}\n`) +
      pktLine(`${A} ${B} refs/heads/task/1\0caps\n`) +
      "0000";
    const push = parsePush(bytes(body));
    expect(push.ok && push.updates).toEqual([
      { oldSha: A, newSha: B, ref: "refs/heads/task/1" },
    ]);
  });

  it("reads SHA-256 object ids", () => {
    const long = "c".repeat(64);
    const push = parsePush(
      bytes(pktLine(`${long} ${long} refs/heads/task/1\n`) + "0000"),
    );
    expect(push.ok).toBe(true);
  });

  it.each([
    ["an empty body", ""],
    ["no flush", pktLine(`${A} ${B} refs/heads/task/1\n`)],
    ["a non-hex length", "zzzz"],
    ["a length past the end", "00ff" + "x"],
    ["a too-short length", "0003"],
    ["no updates", "0000"],
    ["a short sha", pktLine(`abc ${B} refs/heads/task/1\n`) + "0000"],
    [
      "an upper-case sha",
      pktLine(`${A.toUpperCase()} ${B} refs/heads/task/1\n`) + "0000",
    ],
    ["a missing ref", pktLine(`${A} ${B}\n`) + "0000"],
    ["an empty ref", pktLine(`${A} ${B} \n`) + "0000"],
    ["extra fields", pktLine(`${A} ${B} refs/heads/task/1 extra\n`) + "0000"],
    ["a signed push", pktLine("push-cert\0caps\n") + "0000"],
  ])("refuses %s", (_name, body) => {
    expect(parsePush(bytes(body)).ok).toBe(false);
  });

  it("says why a signed push is refused", () => {
    expect(parsePush(bytes(pktLine("push-cert\0caps\n") + "0000"))).toEqual({
      ok: false,
      reason: "signed pushes are not supported",
    });
  });
});

describe("pktLine", () => {
  it("prefixes the length, counting its own 4 bytes, in hex", () => {
    expect(pktLine("hi\n")).toBe("0007hi\n");
    expect(pktLine("x".repeat(12))).toBe("0010" + "x".repeat(12));
  });
});

describe("rejectPushReply", () => {
  const push = {
    updates: [
      { oldSha: A, newSha: B, ref: "refs/heads/main" },
      { oldSha: A, newSha: B, ref: "refs/heads/task/1" },
    ],
    capabilities: ["report-status"],
  };
  const reasons = new Map([["refs/heads/main", "main is not a task branch"]]);

  it("reports every ref as rejected, with its reason", () => {
    expect(rejectPushReply(push, reasons, "another ref was refused")).toBe(
      pktLine("unpack ok\n") +
        pktLine("ng refs/heads/main main is not a task branch\n") +
        pktLine("ng refs/heads/task/1 another ref was refused\n") +
        "0000",
    );
  });

  it("wraps the report in side-band when the push asked for it", () => {
    const reply = rejectPushReply(
      { ...push, capabilities: ["side-band-64k"] },
      reasons,
      "x",
    );
    const report =
      pktLine("unpack ok\n") +
      pktLine("ng refs/heads/main main is not a task branch\n") +
      pktLine("ng refs/heads/task/1 x\n") +
      "0000";
    expect(reply).toBe(
      pktLine("\u0002broker: push refused: main is not a task branch\n") +
        pktLine("\u0001" + report) +
        "0000",
    );
  });

  it("also uses the old side-band", () => {
    expect(
      rejectPushReply(
        { ...push, capabilities: ["side-band"] },
        reasons,
        "x",
      ).slice(4, 11),
    ).toBe("\u0002broker");
  });
});
