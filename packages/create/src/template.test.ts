import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { fill, writeTemplate } from "./template.ts";

const values = {
  name: "shop",
  owner: "ada",
  builderSlug: "ada-shop-builder",
  reviewerSlug: "ada-shop-reviewer",
  factoryVersion: "0.1.0-next.2",
};

describe("fill", () => {
  it("replaces the known placeholders and leaves GitHub expressions alone", () => {
    expect(fill("{{owner}} ${{ github.ref }} {{other}}", values)).toBe(
      "ada ${{ github.ref }} {{other}}",
    );
  });
});

describe("writeTemplate", () => {
  let dir = "";
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes a project with no placeholder left and the files renamed", async () => {
    dir = join(await mkdtemp(join(tmpdir(), "txf-")), "shop");
    await writeTemplate(dir, values);
    expect(existsSync(join(dir, ".gitignore"))).toBe(true);
    expect(existsSync(join(dir, "gitignore"))).toBe(false);
    expect(existsSync(join(dir, "TEMPLATE.md"))).toBe(false);
    const factory = JSON.parse(
      await readFile(join(dir, "factory.json"), "utf8"),
    ) as {
      approvers: string[];
      agents: Record<string, string>;
    };
    expect(factory.approvers).toEqual(["ada"]);
    expect(factory.agents).toEqual({
      builder: "ada-shop-builder[bot]",
      reviewer: "ada-shop-reviewer[bot]",
    });
    const pkg = await readFile(join(dir, "package.json"), "utf8");
    expect(pkg).toContain('"@tx-factory/checks": "0.1.0-next.2"');
    for (const file of [
      "package.json",
      "factory.json",
      ".github/CODEOWNERS",
      ".github/workflows/build.yml",
    ]) {
      expect(await readFile(join(dir, file), "utf8")).not.toMatch(
        /\{\{(name|owner|builderSlug|reviewerSlug|factoryVersion)\}\}/,
      );
    }
  });

  it("refuses a folder that already exists", async () => {
    dir = await mkdtemp(join(tmpdir(), "txf-"));
    await expect(writeTemplate(dir, values)).rejects.toThrow("already exists");
  });
});
