// Mutation testing on a PR: Stryker runs only on the changed files each
// package's stryker.config.js would mutate anyway, and each package's score
// on them must reach the floor (factory.json "mutation.floor").
import { matchesGlob } from "node:path";

/** A package that runs Stryker, and the globs its config mutates. */
export interface MutationPackage {
  path: string;
  mutate: string[];
}

/**
 * The changed files each package's mutation config covers, relative to
 * the package. A glob starting with `!` excludes; packages with no such
 * file are left out.
 */
export function mutationTargets(
  packages: readonly MutationPackage[],
  changed: readonly string[],
): { path: string; files: string[] }[] {
  return packages.flatMap(({ path, mutate }) => {
    const include = mutate.filter((glob) => !glob.startsWith("!"));
    const exclude = mutate
      .filter((glob) => glob.startsWith("!"))
      .map((glob) => glob.slice(1));
    const files = changed
      .filter((file) => file.startsWith(`${path}/`))
      .map((file) => file.slice(path.length + 1))
      .filter(
        (file) =>
          include.some((glob) => matchesGlob(file, glob)) &&
          !exclude.some((glob) => matchesGlob(file, glob)),
      );
    return files.length === 0 ? [] : [{ path, files }];
  });
}

/** A property of a parsed JSON value, if it is an object. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** What a Stryker report says about the mutants it covered (CHK-73). */
export interface MutationScore {
  killed: number;
  survived: number;
  noCoverage: number;
  /** Killed (or timed out) share of covered mutants, in percent. */
  score: number | undefined;
}

/**
 * The share of covered mutants a Stryker JSON report killed. A timeout
 * counts as killed; `NoCoverage` and invalid mutants (compile or runtime
 * errors, ignored) are left out of the score.
 */
export function mutationScore(report: unknown): MutationScore {
  const statuses: string[] = [];
  const files = field(report, "files");
  if (typeof files === "object" && files !== null) {
    for (const file of Object.values(files as Record<string, unknown>)) {
      const mutants = field(file, "mutants");
      if (!Array.isArray(mutants)) continue;
      for (const mutant of mutants as unknown[]) {
        const status = field(mutant, "status");
        if (typeof status === "string") statuses.push(status);
      }
    }
  }
  const count = (...names: string[]) =>
    statuses.filter((status) => names.includes(status)).length;
  const killed = count("Killed", "Timeout");
  const survived = count("Survived");
  const covered = killed + survived;
  return {
    killed,
    survived,
    noCoverage: count("NoCoverage"),
    score: covered === 0 ? undefined : (killed * 100) / covered,
  };
}

/** A score as the reports show it: one decimal, rounded down. */
export function percent(score: number): string {
  return `${String(Math.floor(score * 10) / 10)}%`;
}

/** Packages whose score on changed files is below the floor (CHK-73). */
export function mutationFloorProblems(
  scores: readonly { path: string; score: number | undefined }[],
  floor: number,
): string[] {
  return scores.flatMap(({ path, score }) =>
    score !== undefined && score < floor
      ? [
          `${path} killed ${percent(score)} of covered mutants, below the ${String(floor)}% floor`,
        ]
      : [],
  );
}
