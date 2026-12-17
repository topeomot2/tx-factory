import { describe, expect, it } from "vitest";
import {
  approvalCurrentProblems,
  bodyHash,
  contractMatchProblems,
  issueSections,
  recordedBodyHash,
  requirementTexts,
  specMatchProblems,
} from "./spec-match.ts";

describe("the spec PR matches its approved issue", () => {
  it("CHK-42: reads the Spec and Contracts sections of a spec issue", () => {
    const body = [
      "## Files",
      "",
      "- specs/modules/shop.md",
      "",
      "## Spec",
      "",
      "### SHOP-1: Adds an item",
      "",
      "- adds it",
      "",
      "## Contracts",
      "",
      "```ts",
      "export const Item = z.object({});",
      "```",
      "",
      "## Open questions",
      "",
      "- None.",
    ].join("\n");

    expect(issueSections(body)).toEqual({
      spec: "### SHOP-1: Adds an item\n\n- adds it",
      contracts: "```ts\nexport const Item = z.object({});\n```",
    });
    expect(
      issueSections("## Spec\n\n### SHOP-1: Adds\n\n## Open questions\n"),
    ).toEqual({ spec: "### SHOP-1: Adds", contracts: "" });

    // A spec copied in with its own "##" headings, and "##" in code.
    const copied = [
      "## Spec",
      "",
      "# Shop",
      "",
      "## Requirements",
      "",
      "## SHOP-1: Adds an item",
      "",
      "```md",
      "## Contracts",
      "```",
      "",
      "## Open questions",
      "",
      "- None.",
      "",
      "## Contracts",
      "",
      "None.",
      "",
      "## Open questions",
      "",
      "- None.",
    ].join("\n");
    expect(issueSections(copied)).toEqual({
      spec: [
        "# Shop",
        "",
        "## Requirements",
        "",
        "## SHOP-1: Adds an item",
        "",
        "```md",
        "## Contracts",
        "```",
        "",
        "## Open questions",
        "",
        "- None.",
      ].join("\n"),
      contracts: "None.",
    });
  });

  it("CHK-43: reads each requirement and its text from a spec", () => {
    const spec = [
      "### SHOP-1: Adds an item [draft]",
      "",
      "- **Input:** an item",
      "- **Expected:** it is in the cart",
      "",
      "### SHOP-2: Removes an item",
      "",
      "The item   is gone",
      "from the    cart.",
      "",
      "### SHOP-3: Names the [draft] mark",
      "",
      "The body may say [draft] too.",
      "",
      "## Invariants",
      "",
      "Not part of SHOP-2.",
    ].join("\n");

    expect(requirementTexts(spec)).toEqual(
      new Map([
        [
          "SHOP-1",
          "Adds an item - **Input:** an item - **Expected:** it is in the cart",
        ],
        ["SHOP-2", "Removes an item The item is gone from the cart."],
        ["SHOP-3", "Names the [draft] mark The body may say [draft] too."],
      ]),
    );

    // Any heading level from ## to ####, and "#" lines in code stay inside.
    const levels = [
      "## SHOP-1: Adds",
      "",
      "```sh",
      "# not a heading",
      "```",
      "#### SHOP-2: Removes",
      "",
      "Gone.",
      "# Title",
      "",
      "Not part of SHOP-2.",
    ].join("\n");
    expect(requirementTexts(levels)).toEqual(
      new Map([
        ["SHOP-1", "Adds ```sh # not a heading ```"],
        ["SHOP-2", "Removes Gone."],
      ]),
    );
  });

  it("CHK-44: a spec PR's new or changed requirements match its approved issue", () => {
    const approved = new Map([
      ["SHOP-1", "Adds an item"],
      ["SHOP-2", "Removes an item"],
      ["SHOP-4", "Empties the cart"],
    ]);
    const changed = new Map([
      ["SHOP-1", "Adds an item"],
      ["SHOP-2", "Removes every item"],
      ["SHOP-3", "Counts the items"],
    ]);

    const problems = specMatchProblems(approved, changed);

    expect(problems).toHaveLength(3);
    expect(problems.join("\n")).toMatch(/SHOP-2 differs/);
    expect(problems.join("\n")).toMatch(/SHOP-3 is not in the approved issue/);
    expect(problems.join("\n")).toMatch(/SHOP-4 is in the approved issue/);
  });

  it("CHK-45: contracts in the issue appear in the PR's contract files", () => {
    const contracts = [
      "```ts",
      "export const Item = z.object({",
      "  id: z.string(),",
      "});",
      "```",
      "",
      "```ts",
      "export const Cart = z.array(Item);",
      "```",
    ].join("\n");
    const file =
      "import { z } from 'zod';\n\nexport const Item = z.object({\n    id: z.string(),\n});\n";

    expect([
      contractMatchProblems(contracts, [file]).length,
      contractMatchProblems("None.", [file]).length,
      contractMatchProblems("None.", []).length,
    ]).toEqual([1, 1, 0]);
  });

  it("CHK-46: reads the issue body hash recorded at approval", () => {
    const builder = "tp-tx-builder[bot]";

    expect(
      recordedBodyHash(
        [
          { author: builder, body: "approved-body: sha256:aaa" },
          { author: "someone", body: "approved-body: sha256:bbb" },
          { author: builder, body: "Recorded.\napproved-body: sha256:ccc" },
        ],
        builder,
      ),
    ).toBe("ccc");
    expect(
      recordedBodyHash(
        [
          { author: builder, body: "Looks good" },
          { author: "someone", body: "approved-body: sha256:bbb" },
        ],
        builder,
      ),
    ).toBeUndefined();
  });

  it("CHK-47: the approval holds only while the issue body is unchanged", () => {
    const body = "## Spec\n\n### SHOP-1: Adds an item\n";
    const recorded = bodyHash(body);

    expect(approvalCurrentProblems(body, recorded)).toEqual([]);
    expect(
      approvalCurrentProblems(`${body}\nOne more line`, recorded).join(),
    ).toMatch(/changed after approval/);
    expect(approvalCurrentProblems(body, undefined).join()).toMatch(
      /no approval was recorded/,
    );
  });
});
