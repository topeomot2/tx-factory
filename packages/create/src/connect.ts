// --connect <owner/name>: runs the factory of a repo that is on v2 already on
// a broker and box that exist. Changes no file in the repo.
import { execFileSync } from "node:child_process";
import * as p from "@clack/prompts";
import { flyProblem } from "./fly.ts";
import { api, tryApi } from "./gh.ts";
import { factoryRepo } from "./github-setup.ts";
import { setUpRules } from "./rules.ts";
import {
  askAppAccess,
  askExisting,
  askOrg,
  finishBox,
  takeOver,
} from "./takeover.ts";
import { changed, stop } from "./ui.ts";

export async function connectRepo(target: string | undefined): Promise<void> {
  if (target === undefined || !/^[\w.-]+\/[\w.-]+$/.test(target)) {
    stop("Name the repo, for example: --connect ada/shop");
  }
  const flyIssue = flyProblem();
  if (flyIssue !== undefined) {
    stop(flyIssue);
  }
  const found = tryApi("GET", `/repos/${target}`) as
    { full_name: string; permissions?: { admin?: boolean } } | undefined;
  if (found === undefined) {
    stop(`gh can't see github.com/${target}. Is it signed in (gh auth login)?`);
  }
  const repo = found.full_name;
  if (found.permissions?.admin !== true) {
    stop(`You need to be an admin of ${repo} to change its rulesets.`);
  }
  const project = factoryRepo(
    tryApi("GET", `/repos/${repo}/contents/factory.json`),
    tryApi("GET", `/repos/${repo}/contents/package.json`),
  );
  if (typeof project === "string") {
    stop(`${repo} can't run on a box: ${project}.`);
  }
  for (const part of ["broker", "orchestrator"]) {
    try {
      execFileSync(
        "npm",
        ["view", `@tx-factory/${part}@${project.version}`, "version"],
        { stdio: "pipe", shell: process.platform === "win32" },
      );
    } catch {
      stop(
        `npm has no @tx-factory/${part}@${project.version}, or can't be reached.`,
      );
    }
  }

  // The factory starts on these at its first poll, so say it before anything.
  const waiting = api(
    "GET",
    `/repos/${repo}/issues?labels=approved&state=open`,
  ) as { number: number; title: string }[];
  if (waiting.length > 0) {
    p.note(
      waiting.map((i) => `#${String(i.number)} ${i.title}`).join("\n"),
      "Approved issues the factory will start on",
    );
  }
  const org = await askOrg();
  const reuse = await askExisting(org, repo);
  if (reuse.builderSlug !== project.builderSlug) {
    stop(
      `${reuse.brokerApp} acts as ${reuse.builderSlug}, but ${repo}'s factory.json names ${project.builderSlug} (agents.builder). Change it there first.`,
    );
  }
  await askAppAccess(reuse.builderSlug, repo);
  setUpRules(repo, true);

  const sprite = { name: reuse.spriteName, org };
  const brokerUrl = `https://${reuse.brokerApp}.fly.dev`;
  const tokens = await takeOver(reuse, sprite, {
    repo,
    owners: project.owners,
    version: project.version,
  });
  await finishBox(sprite, {
    repo,
    brokerUrl,
    tokens,
    builderSlug: reuse.builderSlug,
    retry: true,
  });
  p.note(
    [
      `Broker:  ${brokerUrl} (fly logs --app ${reuse.brokerApp})`,
      `Box:     fly sprites console --org ${org} --sprite ${sprite.name}`,
      ...changed.map((line) => `- ${line}`),
    ].join("\n"),
    `${repo} runs on the factory`,
  );
  p.outro("Add the `approved` label to a spec issue to start.");
}
