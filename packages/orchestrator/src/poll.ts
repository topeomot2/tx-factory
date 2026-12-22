// The short half, run every 5 minutes: brings factory.db in line with the
// issues' labels. It starts nothing itself and can run again at any time,
// after a crash or beside the worker, with the same result.
import type { Broker, Controls } from "./broker.ts";
import type { Mode, Settings } from "./config.ts";
import type { Db } from "./db.ts";

/** The cursor of a task added by hand (cli.ts `add`), not from a label. */
export const BY_HAND = -1;

export async function poll({
  mode,
  db,
  broker,
  settings,
  log,
}: {
  mode: Mode;
  db: Db;
  broker: Broker;
  settings: Settings;
  log: (line: string) => void;
}): Promise<void> {
  const approved = new Set<number>();
  for (const issue of await broker.approvedIssues()) {
    const controls = await broker.controls(issue);
    // The label alone is not enough: an owner must have added it.
    if (controls.approved === undefined) continue;
    approved.add(issue);
    await reconcile(issue, controls);
  }
  for (const task of db.tasks("queued", "running", "blocked")) {
    if (task.cursor === BY_HAND || approved.has(task.issue)) continue;
    if (mode === "shadow" && (await stillApproved(task.issue))) continue;
    db.stopTask(task.issue, "the issue is no longer open and approved");
    log(`#${String(task.issue)}: no longer approved`);
  }

  /**
   * Someone else works on the same issue and closes it when their PR merges. The shadow
   * run goes on, as long as the owner's label is there and no `stop`.
   */
  async function stillApproved(issue: number): Promise<boolean> {
    const { approved, stop } = await broker.controls(issue);
    return approved !== undefined && stop === undefined;
  }

  async function reconcile(issue: number, controls: Controls): Promise<void> {
    const name = `#${String(issue)}`;
    const limits = {
      autonomy: controls.autonomy?.value ?? settings.autonomy,
      minutes: controls.time?.value ?? settings.minutes,
      budgetUsd: controls.budget?.value ?? settings.budgetUsd,
    };
    const resume = controls.resume?.eventId ?? 0;
    const task = db.task(issue);
    if (task === undefined) {
      if (controls.stop !== undefined) return;
      const { title, body } = await broker.issue(issue);
      // A `resume` from before the task existed resumes nothing.
      db.addTask({ issue, title, body, ...limits, cursor: resume });
      log(`${name}: queued`);
      return;
    }
    db.setControls(issue, limits);
    if (controls.stop !== undefined) {
      db.stopTask(issue, "the owner said stop");
      return;
    }
    if (resume <= task.cursor) return;
    db.skipResume(issue, resume);
    const { ownerComments } = await broker.issue(issue);
    const notes = ownerComments
      .map(({ at, body }) => `${at}\n${body}`)
      .join("\n\n");
    if (db.resumeTask(issue, resume, notes)) log(`${name}: resumed`);
  }
}
