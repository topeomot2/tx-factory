// The changed files Stryker should mutate on this PR, per package: the
// files each package's stryker.config.js covers that this branch changed.
// Run: pnpm mutation:targets  (prints JSON: [{ path, files }])
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type MutationPackage, mutationTargets } from "../mutation.ts";
import { changedFiles, git, root } from "./shared.ts";

const configs = git("ls-files", "*/stryker.config.js", "stryker.config.js")
  .split("\n")
  .filter((file) => file !== "" && existsSync(join(root, file)));

const packages: MutationPackage[] = [];
for (const file of configs) {
  const module = (await import(pathToFileURL(join(root, file)).href)) as {
    default?: { mutate?: unknown };
  };
  const mutate = module.default?.mutate;
  packages.push({
    path: file.slice(0, -"/stryker.config.js".length),
    mutate: Array.isArray(mutate)
      ? mutate.filter((glob): glob is string => typeof glob === "string")
      : [],
  });
}

console.log(JSON.stringify(mutationTargets(packages, changedFiles("ACMR"))));
