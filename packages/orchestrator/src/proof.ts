// Runs the test a reviewer wrote to show that code is wrong. The test checks
// against `RESULT`, and runs twice: with the wrong result the reviewer says
// the code gives, which must pass, and with the right one, which must fail.
// So a test that is broken, or fails for another reason, shows nothing.
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { z } from "zod";
import type { Finding } from "./schemas.ts";
import { isInside } from "./worktree.ts";

export type ProofTest = Finding["proof"]["test"];

/** Runs `pnpm <args>` in `folder`; `heavy` when it starts containers. */
export type RunTest = (
  args: string[],
  folder: string,
  heavy: boolean,
) => Promise<unknown>;

export interface Prover {
  /**
   * `shown`: the code gives the wrong result, and not the right one.
   * `refuted`: it gives the right one. `unclear`: the test shows neither.
   */
  prove(id: string, test: ProofTest): Promise<"shown" | "refuted" | "unclear">;
  /** Whether the code now gives the right result; undefined if unclear. */
  isFixed(id: string, test: ProofTest): Promise<boolean | undefined>;
}

/** Unit and integration tests, where Vitest's shared settings find them. */
const TEST_FILE =
  /^(?:.+\/)?src\/(?:.+\/)?[^/]+?(\.integration)?\.test\.(tsx?)$/;

const ReportSchema = z.object({
  success: z.boolean(),
  numPassedTests: z.number(),
  numFailedTests: z.number(),
});

export function createProver(root: string, run: RunTest): Prover {
  async function passes(
    id: string,
    test: ProofTest,
    result: string,
  ): Promise<boolean | undefined> {
    const [match, integration = "", extension = ""] =
      TEST_FILE.exec(test.path) ?? [];
    const folder = join(root, dirname(test.path));
    if (match === undefined || !isInside(test.path) || !existsSync(folder)) {
      return undefined;
    }
    // Beside the file it names, so its imports work, but never over it.
    const file = join(
      folder,
      `factory-proof-${id}${integration}.test.${extension}`,
    );
    const home = packageOf(root, folder);
    const out = mkdtempSync(join(tmpdir(), "factory-proof-"));
    const report = join(out, "report.json");
    try {
      writeFileSync(file, `const RESULT = (${result});\n${test.code}\n`);
      await run(
        [
          "exec",
          "vitest",
          "run",
          relative(home, file),
          ...(integration === ""
            ? []
            : ["--config", "vitest.integration.config.ts"]),
          "--reporter=json",
          `--outputFile=${report}`,
        ],
        relative(root, home),
        integration !== "",
      );
      if (!existsSync(report)) return undefined;
      const { success, numPassedTests, numFailedTests } = ReportSchema.parse(
        JSON.parse(readFileSync(report, "utf8")),
      );
      if (numFailedTests > 0) return false;
      return success && numPassedTests > 0 ? true : undefined;
    } finally {
      rmSync(file, { force: true });
      rmSync(out, { recursive: true, force: true });
    }
  }

  return {
    prove: async (id, test) => {
      const wrong = await passes(id, test, test.actual);
      if (wrong === undefined) return "unclear";
      const right = await passes(id, test, test.expected);
      if (right === undefined || right === wrong) return "unclear";
      return wrong ? "shown" : "refuted";
    },
    isFixed: (id, test) => passes(id, test, test.expected),
  };
}

/** The nearest folder with a package.json; the repo itself has one. */
function packageOf(root: string, folder: string): string {
  let at = folder;
  while (at !== root && !existsSync(join(at, "package.json"))) at = dirname(at);
  return at;
}

/** Too short a quote is found anywhere. */
const MIN_QUOTE = 12;

/** Whether what should happen is written down where `source` says. */
export async function isWritten(
  { kind, path, quote }: Finding["proof"]["source"],
  from: {
    issue: string;
    text: (path: string) => Promise<string | undefined>;
  },
): Promise<boolean> {
  switch (kind) {
    case "none":
      return false;
    // These need no one to ask for them.
    case "crash":
    case "data-loss":
    case "security":
      return true;
    case "issue":
      return holds(from.issue, quote);
    case "spec":
      return (
        /^(?:specs|packages\/contracts)\//.test(path) &&
        holds((await from.text(path)) ?? "", quote)
      );
  }
}

function holds(text: string, quote: string): boolean {
  const plain = (from: string) =>
    from.replace(/[*_`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const part = plain(quote);
  return part.length >= MIN_QUOTE && plain(text).includes(part);
}
