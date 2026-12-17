import { describe, expect, it } from "vitest";
import { specIssueProblems, specLintComment } from "./spec-lint.ts";

/** A spec issue body in the template's shape, with parts replaced. */
function issue(parts: { spec?: string; contracts?: string } = {}): string {
  return [
    "## Files",
    "",
    "- specs/modules/shop.md",
    "",
    "## Spec",
    "",
    parts.spec ?? "### SHOP-1: Adds an item\n\n- adds it",
    "",
    "## Contracts",
    "",
    parts.contracts ?? "None.",
    "",
    "## Open questions",
    "",
    "- None.",
  ].join("\n");
}

describe("a spec issue has the shape planning needs", () => {
  it("CHK-59: a spec issue in the template's shape has no problems", () => {
    expect(specIssueProblems(issue())).toEqual([]);
    expect(
      specIssueProblems(
        issue({
          spec: "# Shop\n\n## Requirements\n\n## SHOP-1: Adds\n\n#### SHOP-2: Removes",
          contracts: "None. Nothing changes.",
        }),
      ),
    ).toEqual([]);
  });

  it("CHK-60: each missing template section is a problem", () => {
    const body = "## Spec\n\n### SHOP-1: Adds\n\n## Contracts\n\nNone.";
    const problems = specIssueProblems(body);

    expect(problems).toHaveLength(2);
    expect(problems.join("\n")).toMatch(/"## Files" section is missing/);
    expect(problems.join("\n")).toMatch(
      /"## Open questions" section is missing/,
    );
  });

  it("CHK-61: a Spec section with no requirement heading is a problem", () => {
    expect(
      specIssueProblems(issue({ spec: "Some words, no requirements." })),
    ).toEqual([expect.stringMatching(/Spec section has no requirements/)]);
    expect(
      specIssueProblems(issue({ spec: "```\n### SHOP-1: In code\n```" })),
    ).toEqual([expect.stringMatching(/Spec section has no requirements/)]);
  });

  it("CHK-62: a requirement written twice or not as a heading is a problem", () => {
    const problems = specIssueProblems(
      issue({
        spec: [
          "### SHOP-1: Adds",
          "### SHOP-1: Adds again",
          "**SHOP-2: Removes**",
          "- **SHOP-3:** Counts",
          "# SHOP-4: Empties",
          "SHOP-1 is mentioned in prose: fine.",
        ].join("\n\n"),
      }),
    );

    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/SHOP-1 is written twice/);
    expect(problems.slice(1).join("\n")).toMatch(/requirement SHOP-2/);
    expect(problems.slice(1).join("\n")).toMatch(/requirement SHOP-3/);
    expect(problems.slice(1).join("\n")).toMatch(/requirement SHOP-4/);
  });

  it("CHK-63: Contracts says None or holds code blocks", () => {
    expect(
      specIssueProblems(
        issue({ contracts: "```ts\nexport const Item = z.object({});\n```" }),
      ),
    ).toEqual([]);
    expect(specIssueProblems(issue({ contracts: "" }))).toEqual([
      expect.stringMatching(/Contracts section is empty/),
    ]);
    expect(specIssueProblems(issue({ contracts: "<!-- a hint -->" }))).toEqual([
      expect.stringMatching(/Contracts section is empty/),
    ]);
    expect(
      specIssueProblems(issue({ contracts: "Item gains an id field." })),
    ).toEqual([expect.stringMatching(/Contracts section has no code block/)]);
  });

  it("CHK-64: a code block left open is a problem", () => {
    const body = `${issue()}\n\n\`\`\`ts\nexport const Item = 1;`;

    expect(specIssueProblems(body).join("\n")).toMatch(/never closed/);
  });

  it("CHK-65: the lint comment lists the problems, or says the issue is ready", () => {
    const failing = specLintComment(["one", "two"]);
    const passing = specLintComment([]);

    expect(failing).toContain("<!-- spec-issue-lint -->");
    expect(failing).toContain("- one\n- two");
    expect(failing).toMatch(/remove and add it\s+again/);
    expect(passing).toContain("<!-- spec-issue-lint -->");
    expect(passing).toMatch(/ready for the owner to approve/);
  });
});

describe("HTML comments, as in the issue template", () => {
  it("do not open a code block when a comment line starts with ```", () => {
    const contracts = [
      "<!-- The schemas the interface needs in packages/contracts, each in a",
      '``` code block, or "None." Only code blocks are compared with the spec PR. -->',
      "",
      "None.",
    ].join("\n");
    expect(specIssueProblems(issue({ contracts }))).toEqual([]);
  });

  it("still find a real unclosed block after a comment", () => {
    const contracts = "<!-- a note -->\n\n```ts\nexport const x = 1;";
    expect(specIssueProblems(issue({ contracts }))[0]).toContain(
      "never closed",
    );
  });
});
