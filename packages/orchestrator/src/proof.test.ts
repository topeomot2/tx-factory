import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createProver, isWritten, type ProofTest } from "./proof.ts";
import { proof } from "./testing/agents.ts";
import { write } from "./testing/repo.ts";

interface Counts {
  numPassedTests: number;
  numFailedTests: number;
  success?: boolean;
}
const PASS: Counts = { numPassedTests: 1, numFailedTests: 0 };
const FAIL: Counts = { numPassedTests: 0, numFailedTests: 1 };

/** A repo with one package, where `run` stands in for Vitest. */
function setup(run: (text: string) => Counts | undefined) {
  const root = mkdtempSync(join(tmpdir(), "proof-"));
  write(root, "package.json", "{}");
  write(root, "apps/api/package.json", "{}");
  write(root, "apps/api/src/shop/shop.ts", "");
  const ran: { args: string[]; folder: string; heavy: boolean }[] = [];
  const texts: string[] = [];
  const prover = createProver(root, (args, folder, heavy) => {
    ran.push({ args, folder, heavy });
    const text = readFileSync(join(root, folder, args[3] ?? ""), "utf8");
    texts.push(text);
    const counts = run(text);
    const out = args.at(-1)?.replace("--outputFile=", "") ?? "";
    if (counts !== undefined) {
      const success = counts.numFailedTests === 0;
      writeFileSync(out, JSON.stringify({ success, ...counts }));
    }
    return Promise.resolve();
  });
  return { root, prover, ran, texts };
}

const test: ProofTest = {
  ...proof.test,
  path: "apps/api/src/shop/shop.test.ts",
};
/** Code whose value is `value`. */
const gives = (value: string) => (text: string) =>
  text.startsWith(`const RESULT = (${value});\n`) ? PASS : FAIL;

describe("a reviewer's test", () => {
  it("runs beside the code with each result, and leaves nothing behind", async () => {
    const { root, prover, ran, texts } = setup(gives("1"));
    expect(await prover.prove("R1-2", test)).toBe("shown");
    expect(texts).toEqual([
      `const RESULT = (1);\n${test.code}\n`,
      `const RESULT = (2);\n${test.code}\n`,
    ]);
    expect(ran[0]).toMatchObject({ folder: "apps/api", heavy: false });
    expect(ran[0]?.args.slice(0, -1)).toEqual([
      "exec",
      "vitest",
      "run",
      "src/shop/factory-proof-R1-2.test.ts",
      "--reporter=json",
    ]);
    expect(readdirSync(join(root, "apps/api/src/shop"))).toEqual(["shop.ts"]);
    const report = ran[0]?.args.at(-1)?.replace("--outputFile=", "") ?? "";
    expect(existsSync(join(report, ".."))).toBe(false);
  });

  it("runs an integration test with its own settings, in the queue", async () => {
    const { prover, ran } = setup(gives("1"));
    const path = "apps/api/src/shop/shop.integration.test.tsx";
    expect(await prover.prove("R1-2", { ...test, path })).toBe("shown");
    expect(ran[0]?.heavy).toBe(true);
    expect(ran[0]?.args.slice(3, 6)).toEqual([
      "src/shop/factory-proof-R1-2.integration.test.tsx",
      "--config",
      "vitest.integration.config.ts",
    ]);
  });

  it.each([
    ["refuted", "the code gives the right result", gives("2")],
    ["unclear", "it gives neither", gives("3")],
    ["unclear", "both pass", () => PASS],
    ["unclear", "nothing ran", () => ({ ...PASS, numPassedTests: 0 })],
    [
      "unclear",
      "the file does not load",
      () => ({ ...FAIL, numFailedTests: 0, success: false }),
    ],
    ["unclear", "there is no report", () => undefined],
    [
      "unclear",
      "only one of the two runs works",
      (text: string) => (text.includes("(1)") ? PASS : undefined),
    ],
  ] as const)("is %s when %s", async (expected, _name, run) => {
    expect(await setup(run).prover.prove("R1-1", test)).toBe(expected);
  });

  it.each([
    "tests/e2e/src/shop.spec.ts",
    "apps/api/shop.test.ts",
    "apps/api/src/gone/shop.test.ts",
    "apps/api/src/../src/shop/shop.test.ts",
    "/apps/api/src/shop/shop.test.ts",
    "",
  ])("does not run at %j", async (path) => {
    const { prover, ran } = setup(gives("1"));
    expect(await prover.prove("R1-1", { ...test, path })).toBe("unclear");
    expect(ran).toEqual([]);
  });

  it("says whether a fix gives the right result", async () => {
    expect(await setup(gives("2")).prover.isFixed("R1-1", test)).toBe(true);
    expect(await setup(gives("1")).prover.isFixed("R1-1", test)).toBe(false);
    const broken = setup(() => undefined);
    expect(await broken.prover.isFixed("R1-1", test)).toBeUndefined();
  });

  it("removes its file also when the run is stopped", async () => {
    const { root, prover } = setup(() => {
      throw new Error("stopped");
    });
    await expect(prover.prove("R1-1", test)).rejects.toThrow("stopped");
    expect(readdirSync(join(root, "apps/api/src/shop"))).toEqual(["shop.ts"]);
  });
});

describe("who says it is wrong", () => {
  const says = (
    kind: Parameters<typeof isWritten>[0]["kind"],
    quote = "",
    path = "",
  ) =>
    isWritten(
      { kind, path, quote },
      {
        issue: "Shop\n\nNever sell **more**\nthan the `stock`.",
        text: (file) =>
          Promise.resolve(
            file.endsWith("gone.md") ? undefined : "At most five tries.",
          ),
      },
    );

  it("is a rule that always holds, or nobody", async () => {
    expect(await says("crash")).toBe(true);
    expect(await says("data-loss")).toBe(true);
    expect(await says("security")).toBe(true);
    expect(await says("none", "Never sell more")).toBe(false);
  });

  it("is a quote the issue holds, whatever its line breaks and marks", async () => {
    expect(await says("issue", "never sell more than the stock")).toBe(true);
    expect(await says("issue", "never sell less than the stock")).toBe(false);
    expect(await says("issue", "than the stock")).toBe(true);
    expect(await says("issue", "the stock")).toBe(false);
    expect(await says("issue", "")).toBe(false);
  });

  it("is a quote in a spec or contract, not in any other file", async () => {
    const quote = "at most five tries";
    expect(await says("spec", quote, "specs/modules/a.md")).toBe(true);
    expect(await says("spec", quote, "packages/contracts/src/a.ts")).toBe(true);
    expect(await says("spec", quote, "plans/issue-7.md")).toBe(false);
    expect(await says("spec", quote, "specs/gone.md")).toBe(false);
    expect(await says("spec", "at most six tries", "specs/a.md")).toBe(false);
  });
});
