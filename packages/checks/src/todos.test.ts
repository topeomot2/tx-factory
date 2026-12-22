import { describe, expect, it } from "vitest";
import { idsToProve, testIds, todosAllowed, todoTitles } from "./todos.ts";

// Test calls are built from parts, so the checks do not read these
// fixtures as tests of this file.
const q = '"';
const todo = ["it", "todo"].join(".");
const testTodo = ["test", "todo"].join(".");
const fixme = ["test", "fixme"].join(".");

describe("todos", () => {
  it("CHK-17: splits the IDs a test file names into real tests and todos", () => {
    const source = [
      `it(${q}SHOP-1: lists items${q}, () => {});`,
      `${todo}(${q}SHOP-2: adds an item${q});`,
      `${fixme}(${q}SHOP-3: checks out${q}, () => {});`,
      `it.each(cases)(${q}SHOP-4: prices %s${q}, () => {});`,
      `${todo}(${q}SHOP-4: prices a refund${q});`,
      `${testTodo}(${q}SHOP-5: empties the cart${q});`,
      `const note = ${q}SHOP-6: not a test${q};`,
    ].join("\n");

    expect(testIds(source)).toEqual({
      real: ["SHOP-1", "SHOP-4"],
      todo: ["SHOP-2", "SHOP-3", "SHOP-5"],
    });
  });

  it("CHK-18: reads the full titles of todo tests, even over several lines", () => {
    const source = [
      `it(${q}SHOP-1: lists items${q}, () => {});`,
      `${todo}(${q}SHOP-2: adds an item${q});`,
      `${fixme}(`,
      `  ${q}SHOP-3: checks out with a long title${q},`,
      "  () => {},",
      ");",
    ].join("\n");

    expect(todoTitles(source)).toEqual([
      `SHOP-2: adds an item`,
      `SHOP-3: checks out with a long title`,
    ]);
  });

  it("CHK-19: the IDs to prove are the ones that became real tests", () => {
    const before = [
      `it(${q}SHOP-1: lists items${q}, () => {});`,
      `${todo}(${q}SHOP-2: adds an item${q});`,
      `${todo}(${q}SHOP-3: removes an item${q});`,
    ].join("\n");
    const after = [
      `it(${q}SHOP-1: lists items${q}, () => {});`,
      `it(${q}SHOP-2: adds an item${q}, () => {});`,
      `${todo}(${q}SHOP-3: removes an item${q});`,
    ].join("\n");

    expect(idsToProve(before, after)).toEqual(["SHOP-2"]);
    expect(idsToProve(undefined, after)).toEqual(["SHOP-1", "SHOP-2"]);
  });

  it.each([
    ["rules", true, true],
    ["rules", false, false],
    ["task", true, false],
    ["other", true, false],
    ["other", false, false],
  ] as const)(
    "CHK-83: %s work, draft %s: todos allowed is %s",
    (kind, draft, allowed) => {
      expect(todosAllowed({ kind, draft })).toBe(allowed);
    },
  );
});
