// Git pre-push: nothing is pushed to main; work reaches it through pull
// requests. Git passes "<local ref> <sha> <remote ref> <sha>" lines on
// stdin. Run: pnpm hooks:check-push
import { readFileSync } from "node:fs";
import { report } from "../shared.ts";

const lines = readFileSync(0, "utf8")
  .split("\n")
  .filter((line) => line.trim() !== "");
const toMain = lines.filter((line) => line.split(" ")[2] === "refs/heads/main");

report(
  "Pushes to main are not allowed",
  toMain.map(
    () => "push a spec/<topic> or impl/<topic> branch and open a pull request",
  ),
  "Nothing is pushed to main",
);
