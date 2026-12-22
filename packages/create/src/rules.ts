// Creates the factory's labels and rulesets on a repo, or brings the ones of
// an older factory up to date.
import * as p from "@clack/prompts";
import { api, tryApi } from "./gh.ts";
import { LABELS, rulesets, withoutAgentReview } from "./github-setup.ts";

export function setUpRules(repo: string, enforced: boolean): void {
  const s = p.spinner();
  s.start("Labels and rulesets");
  for (const label of LABELS) {
    // GitHub refuses a label that exists already, which is fine.
    tryApi("POST", `/repos/${repo}/labels`, label);
  }
  if (!enforced) {
    s.stop("Labels created (rulesets skipped)");
    return;
  }
  const existing = (tryApi("GET", `/repos/${repo}/rulesets`) ?? []) as {
    id: number;
    name: string;
  }[];
  let ready = 0;
  let problem = "";
  for (const ruleset of rulesets()) {
    try {
      const found = existing.find((r) => r.name === ruleset["name"]);
      if (found === undefined) {
        api("POST", `/repos/${repo}/rulesets`, ruleset);
      } else {
        const path = `/repos/${repo}/rulesets/${String(found.id)}`;
        const rules = withoutAgentReview(api("GET", path));
        if (rules !== undefined) {
          api("PUT", path, { rules });
          p.log.step(`"${found.name}" no longer requires "Agent review"`);
        }
      }
      ready++;
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
  }
  s.stop(`Labels and ${String(ready)} of 3 rulesets ready`);
  if (problem !== "") {
    p.log.warn(
      `GitHub refused a ruleset (on GitHub Free it needs a public repo):\n${problem}\n` +
        `Check them under https://github.com/${repo}/settings/rules.`,
    );
  }
}
