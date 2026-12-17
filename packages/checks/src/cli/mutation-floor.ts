// Mutation floor on changed files (CHK-73): reads each package's Stryker
// report (<package>/reports/mutation/mutation.json), prints the scores as
// Markdown table rows, and fails when one is below factory.json
// "mutation.floor". A missing report fails too.
// Run: pnpm mutation:floor <package>...
import { existsSync } from "node:fs";
import { join } from "node:path";
import { mutationFloorProblems, mutationScore, percent } from "../mutation.ts";
import { factory, prop } from "./github.ts";
import { readText, report, root } from "./shared.ts";

const floor = Number(prop(prop(factory(), "mutation"), "floor"));
if (!Number.isFinite(floor)) {
  report("factory.json has no mutation.floor", ["set mutation.floor"], "");
  process.exit();
}

const problems: string[] = [];
const scores: { path: string; score: number | undefined }[] = [];
const rows = [
  "| Package | Killed | Survived | No coverage | Score on covered code |",
  "| --- | --- | --- | --- | --- |",
];
for (const path of process.argv.slice(2)) {
  const file = join(path, "reports/mutation/mutation.json");
  if (!existsSync(join(root, file))) {
    problems.push(`${path} has no Stryker report (did Stryker fail?)`);
    rows.push(`| ${path} | | | | no report |`);
    continue;
  }
  const score = mutationScore(JSON.parse(readText(file)));
  scores.push({ path, score: score.score });
  rows.push(
    `| ${path} | ${String(score.killed)} | ${String(score.survived)} | ${String(score.noCoverage)} | ${score.score === undefined ? "n/a" : percent(score.score)} |`,
  );
}
console.log(rows.join("\n"));
report(
  `Mutation score below the ${String(floor)}% floor`,
  [...problems, ...mutationFloorProblems(scores, floor)],
  `Every changed package reaches the ${String(floor)}% floor`,
);
