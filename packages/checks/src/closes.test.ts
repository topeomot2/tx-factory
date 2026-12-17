import { describe, expect, it } from "vitest";
import { closedIssues, closesProblems, issuesToClose } from "./closes.ts";

const spec = (issue: string) =>
  `---\nid: ORD\nstatus: approved\n${issue}---\n\n# Orders\n`;

describe("closing spec issues", () => {
  it.each([
    ["Closes #12", [12]],
    ["fixes #3 and resolves #4", [3, 4]],
    ["CLOSED: #7", [7]],
    ["Closes owner/repo#9", [9]],
    ["Part of #12", []],
    ["closes 12", []],
    ["Closes #", []],
    ["encloses #5", []],
  ])("CHK-39: %j closes %j", (body, issues) => {
    expect(closedIssues(body)).toEqual(issues);
  });

  it("CHK-40: the issues to close are the ones changed specs newly name", () => {
    const changes = [
      { before: undefined, after: spec("issue: 15\n") },
      { before: spec(""), after: spec("issue: 12\n") },
      { before: spec("issue: 12\n"), after: spec("issue: 12\n") },
      { before: spec("issue: 9\n"), after: spec("issue: 12\n") },
      { before: spec("issue: 8\n"), after: undefined },
      { before: spec(""), after: spec("") },
    ];

    expect(issuesToClose(changes)).toEqual([12, 15]);
  });

  it("CHK-41: a description must close every issue to close", () => {
    expect([
      closesProblems([12, 15], "Closes #12\nCloses #15").length,
      closesProblems([12, 15], "Closes #12\nPart of #15").length,
      closesProblems([], "No issue here").length,
    ]).toEqual([0, 1, 0]);
  });
});
