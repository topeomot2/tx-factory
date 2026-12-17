import { issuesToClose } from "../closes.ts";
import { atRef } from "./hooks/context.ts";
import { baseRef, changedFiles, readText } from "./shared.ts";

/** Spec issues this branch's specs newly name, compared with the base. */
export function branchIssuesToClose(base = baseRef()): number[] {
  const specs = changedFiles().filter(
    (path) =>
      /^specs\/.+\.md$/.test(path) &&
      !path.startsWith("specs/_templates/") &&
      path !== "specs/README.md",
  );
  return issuesToClose(
    specs.map((path) => ({
      before: atRef(base, path),
      after: atRef("HEAD", path) === undefined ? undefined : readText(path),
    })),
  );
}
