// A broker and box that exist already: asking for them, moving them to another
// repo, and the last steps every box goes through.
import * as p from "@clack/prompts";
import {
  type BrokerTokens,
  brokerSettings,
  deployBroker,
  fly,
  flyNameProblem,
  flyOrgs,
  newTokens,
  pairedWith,
  setBrokerSecrets,
  setUpBox,
  smokeTest,
  switchOn,
  takeOverBox,
  tokenLines,
} from "./fly.ts";
import { openBrowser, tryApi } from "./gh.ts";
import { builderOf } from "./github-setup.ts";
import { answer, brokerUp, changed, stop } from "./ui.ts";

/** Which of the user's Fly organizations to use. */
export async function askOrg(): Promise<string> {
  const choices = flyOrgs();
  return choices.length === 1
    ? (choices[0]?.slug ?? "")
    : answer(
        await p.select({
          message: "Which Fly.io organization pays for the box and broker",
          options: choices.map((o) => ({
            value: o.slug,
            label: `${o.name} (${o.slug})`,
          })),
        }),
      );
}

export interface Existing {
  brokerApp: string;
  spriteName: string;
  /** The repo they serve now. */
  oldRepo: string;
  region: string;
  builderSlug: string;
}

/** Asks for a broker and box that exist, and checks both can be taken over. */
export async function askExisting(
  org: string,
  repo: string,
): Promise<Existing> {
  const brokerApp = answer(
    await p.text({
      message: "The broker's Fly app (fly apps list)",
      validate: (v) => flyNameProblem(v ?? ""),
    }),
  );
  const spriteName = answer(
    await p.text({
      message: "The box's Sprite (fly sprites list)",
      validate: (v) => flyNameProblem(v ?? ""),
    }),
  );
  const owner = repo.split("/")[0] ?? "";
  const broker = brokerSettings(brokerApp);
  fly(["sprites", "info", "--org", org, "--sprite", spriteName]);
  // The broker's GitHub App is private, so only its own account can install it.
  if (broker.repo.split("/")[0]?.toLowerCase() !== owner.toLowerCase()) {
    stop(
      `${brokerApp} serves ${broker.repo}. Its GitHub App can only reach repos of that account, not ${owner}'s.`,
    );
  }
  const builderSlug =
    builderOf(tryApi("GET", `/repos/${broker.repo}/contents/factory.json`)) ??
    answer(
      await p.text({
        message: `The slug of the GitHub App ${brokerApp} acts as (github.com/apps/<slug>)`,
        validate: (v) =>
          /^[a-z0-9-]+$/.test(v ?? "") ? undefined : "Such as my-app-builder",
      }),
    );
  if (broker.repo.toLowerCase() === repo.toLowerCase()) {
    p.log.info(`${brokerApp} serves ${repo} already. This sets both up again.`);
  } else {
    p.note(
      `${brokerApp} and ${spriteName} serve ${broker.repo} now. Its factory stops\n` +
        "until you point them back. This run takes a checkpoint of the box, moves\n" +
        "that project's checkout and task list to ~/parked on it, and deploys the\n" +
        "broker again for the new repo. The model keys and the GitHub App stay.",
      "Taking them over",
    );
  }
  if (!answer(await p.confirm({ message: "Go on?" }))) {
    stop("Stopped. Nothing was changed.");
  }
  return {
    brokerApp,
    spriteName,
    oldRepo: broker.repo,
    region: broker.region,
    builderSlug,
  };
}

/** Sends the user to GitHub to give the app access to one more repo. */
export async function askAppAccess(slug: string, repo: string): Promise<void> {
  const url = `https://github.com/apps/${slug}/installations/new`;
  p.log.info(
    `${openBrowser(url) ? "Opened" : "Open"} ${url}\nAdd ${repo} to the repositories ${slug} can access, next to the ones it has, and click Save.`,
  );
  while (!answer(await p.confirm({ message: `Did you add ${repo}?` }))) {
    p.log.info("The factory can't reach the repo until you do.");
  }
}

/**
 * Moves an existing broker and box to a repo. Returns the box's new tokens, or
 * undefined when it keeps the ones it has.
 */
export async function takeOver(
  reuse: Existing,
  sprite: { name: string; org: string },
  options: { repo: string; owners: string; version: string },
): Promise<BrokerTokens | undefined> {
  const { repo } = options;
  const { brokerApp } = reuse;
  const moved = reuse.oldRepo.toLowerCase() !== repo.toLowerCase();
  const brokerUrl = `https://${brokerApp}.fly.dev`;
  const s = p.spinner();
  let tokens: BrokerTokens | undefined;
  const paired = pairedWith(sprite, brokerUrl);
  s.start(`Taking a checkpoint of ${sprite.name} and stopping its factory`);
  if (moved) {
    changed.push(
      `the box ${sprite.name} no longer runs ${reuse.oldRepo}. To go back: fly sprites checkpoint list --org ${sprite.org} --sprite ${sprite.name}, then fly sprites restore --org ${sprite.org} --sprite ${sprite.name} <version>`,
    );
  }
  takeOverBox(sprite, `https://github.com/${repo}`);
  s.stop(`${sprite.name} is free for ${repo}`);
  if (!paired) {
    // The box has another broker's tokens, or none: give both sides new ones.
    tokens = newTokens();
    setBrokerSecrets(brokerApp, tokenLines(tokens));
  }
  if (moved) {
    changed.push(
      `the broker ${brokerApp} serves ${repo} now. To go back, deploy it again with GITHUB_REPO = "${reuse.oldRepo}"${paired ? "" : ", and give the old box the broker's new tokens"}`,
    );
  }
  p.log.step(`Deploying the broker to ${brokerUrl}`);
  await deployBroker({ app: brokerApp, region: reuse.region, ...options });
  if (!(await brokerUp(brokerUrl))) {
    stop(
      `${brokerUrl}/health did not answer. See: fly logs --app ${brokerApp}`,
    );
  }
  return tokens;
}

/** Installs the factory on the box, tests it, and switches it on. */
export async function finishBox(
  sprite: { name: string; org: string },
  options: {
    repo: string;
    brokerUrl: string;
    tokens: BrokerTokens | undefined;
    builderSlug: string;
    /** Offer to try the smoke test again, instead of stopping. */
    retry: boolean;
  },
): Promise<void> {
  const s = p.spinner();
  setUpBox(sprite, {
    repoUrl: `https://github.com/${options.repo}`,
    brokerUrl: options.brokerUrl,
    tokens: options.tokens,
    onStep: (step) => {
      p.log.step(step);
    },
  });
  for (;;) {
    s.start("Smoke test: the box reads the repo's issues through the broker");
    try {
      smokeTest(sprite);
      break;
    } catch (error) {
      s.stop("The smoke test did not pass");
      const message = error instanceof Error ? error.message : String(error);
      if (!options.retry) {
        stop(message);
      }
      p.log.warn(
        `${message}\nOne cause: the GitHub App ${options.builderSlug} can't reach ${options.repo} yet.`,
      );
      if (!answer(await p.confirm({ message: "Try again?" }))) {
        stop("Stopped. The factory is not on.");
      }
    }
  }
  switchOn(sprite);
  s.stop("Smoke test passed; the factory is on and polls every 5 minutes");
}
