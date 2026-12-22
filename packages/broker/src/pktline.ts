// Reads the ref updates at the start of a git push (the receive-pack request
// body), so the broker can refuse a push before it reaches GitHub. Format:
// https://git-scm.com/docs/gitprotocol-pack ("Reference Update Request").
import type { RefUpdate } from "./policy.ts";

export type ParsedPush =
  | { ok: true; updates: RefUpdate[]; capabilities: string[] }
  | { ok: false; reason: string };

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/**
 * The ref updates in a receive-pack request: pkt-lines of
 * `<old> <new> <ref>` (the first carries capabilities after a NUL), ending
 * at a flush packet (`0000`). Shallow lines before them are skipped. A
 * signed push (`push-cert`) or anything malformed is refused.
 */
export function parsePush(body: Uint8Array): ParsedPush {
  const updates: RefUpdate[] = [];
  let capabilities: string[] = [];
  const decoder = new TextDecoder();
  let at = 0;
  for (;;) {
    if (at + 4 > body.length) {
      return { ok: false, reason: "the push ended before its ref list did" };
    }
    const lengthText = decoder.decode(body.subarray(at, at + 4));
    if (!/^[0-9a-f]{4}$/.test(lengthText)) {
      return { ok: false, reason: "the push is not in git's pkt-line format" };
    }
    const length = parseInt(lengthText, 16);
    if (length === 0) break;
    if (length < 5 || at + length > body.length) {
      return { ok: false, reason: "the push has a bad pkt-line length" };
    }
    const line = decoder
      .decode(body.subarray(at + 4, at + length))
      .replace(/\n$/, "");
    at += length;
    const [command = "", caps] = line.split("\0");
    if (caps !== undefined && updates.length === 0) {
      capabilities = caps.split(" ").filter((cap) => cap !== "");
    }
    if (command.startsWith("shallow ")) continue;
    if (command.startsWith("push-cert")) {
      return { ok: false, reason: "signed pushes are not supported" };
    }
    const [oldSha, newSha, ref, ...rest] = command.split(" ");
    if (
      oldSha === undefined ||
      newSha === undefined ||
      ref === undefined ||
      rest.length > 0 ||
      !SHA.test(oldSha) ||
      !SHA.test(newSha) ||
      ref === ""
    ) {
      return { ok: false, reason: "the push has a malformed ref update" };
    }
    updates.push({ oldSha, newSha, ref });
  }
  if (updates.length === 0) {
    return { ok: false, reason: "the push updates no refs" };
  }
  return { ok: true, updates, capabilities };
}

/** One pkt-line, for building pushes in tests and error replies. */
export function pktLine(text: string): string {
  return (text.length + 4).toString(16).padStart(4, "0") + text;
}

const FLUSH = "0000";

/** Wraps data in side-band pkt-lines on one band, in chunks git accepts. */
function sideBand(band: 1 | 2, data: string): string {
  const out: string[] = [];
  for (let at = 0; at < data.length; at += 65_000) {
    out.push(pktLine(String.fromCharCode(band) + data.slice(at, at + 65_000)));
  }
  return out.join("");
}

/**
 * The reply GitHub would send for a push it rejected, so git prints each
 * ref as "[remote rejected] (<reason>)" and exits non-zero, instead of
 * reporting a hang-up. Uses side-band when the push asked for it.
 */
export function rejectPushReply(
  push: { updates: readonly RefUpdate[]; capabilities: readonly string[] },
  reasons: ReadonlyMap<string, string>,
  fallback: string,
): string {
  const report =
    pktLine("unpack ok\n") +
    push.updates
      .map((u) => pktLine(`ng ${u.ref} ${reasons.get(u.ref) ?? fallback}\n`))
      .join("") +
    FLUSH;
  const sideband = push.capabilities.some(
    (cap) => cap === "side-band" || cap === "side-band-64k",
  );
  if (!sideband) return report;
  return (
    sideBand(
      2,
      `broker: push refused: ${[...new Set(reasons.values())].join("; ")}\n`,
    ) +
    sideBand(1, report) +
    FLUSH
  );
}
