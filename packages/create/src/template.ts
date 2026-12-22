// Copies the project template into a new project folder, filling in the
// placeholders listed in template/TEMPLATE.md.
import { existsSync } from "node:fs";
import { cp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface TemplateValues {
  name: string;
  owner: string;
  builderSlug: string;
  factoryVersion: string;
}

const PLACEHOLDERS = [
  "name",
  "owner",
  "builderSlug",
  "factoryVersion",
] as const;

/**
 * Replaces each `{{placeholder}}` with its value. Only the four known
 * names are replaced, so GitHub expressions (`${{ github.ref }}`) and any
 * other braces are left as they are.
 */
export function fill(text: string, values: TemplateValues): string {
  let out = text;
  for (const key of PLACEHOLDERS) {
    out = out.replaceAll(`{{${key}}}`, values[key]);
  }
  return out;
}

/** The template folder: bundled next to dist/ when published, else the repo's. */
export function templateDir(): string {
  const candidates = [
    fileURLToPath(new URL("../template", import.meta.url)),
    fileURLToPath(new URL("../../../template", import.meta.url)),
  ];
  const found = candidates.find((dir) => existsSync(join(dir, "TEMPLATE.md")));
  if (found === undefined) {
    throw new Error(`Template not found in ${candidates.join(" or ")}`);
  }
  return found;
}

async function files(dir: string, prefix = ""): Promise<string[]> {
  const entries = await readdir(join(dir, prefix), { withFileTypes: true });
  const nested = await Promise.all(
    entries.map((entry) => {
      const path = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      return entry.isDirectory() ? files(dir, path) : Promise.resolve([path]);
    }),
  );
  return nested.flat();
}

/** Copies the template into `target` (which must not exist yet) and fills it. */
export async function writeTemplate(
  target: string,
  values: TemplateValues,
): Promise<void> {
  if (existsSync(target)) {
    throw new Error(`${target} already exists`);
  }
  await cp(templateDir(), target, { recursive: true });
  await rm(join(target, "TEMPLATE.md"));
  // npm drops files named .gitignore from packages, so it ships as gitignore.
  await rename(join(target, "gitignore"), join(target, ".gitignore"));
  for (const file of await files(target)) {
    const path = join(target, file);
    const text = await readFile(path, "utf8");
    const filled = fill(text, values);
    if (filled !== text) {
      await writeFile(path, filled);
    }
  }
}

/** Replaces a name in every file of the project the template wrote. */
export async function replaceInProject(
  dir: string,
  from: string,
  to: string,
): Promise<void> {
  const written = await files(templateDir());
  for (const file of written) {
    const path = join(dir, file);
    if (!existsSync(path)) {
      continue;
    }
    const text = await readFile(path, "utf8");
    if (text.includes(from)) {
      await writeFile(path, text.replaceAll(from, to));
    }
  }
}

/** The project's README, written instead of copied. */
export function readme(name: string, repo: string): string {
  return `# ${name}

Built by an AI software factory ([tx-factory](https://github.com/topeomot2/tx-factory)).
Features start as spec issues; agents write the specs, tests and code, and
the checks make sure they followed the process.

## Start a feature

1. Open a new issue with the **Spec** template, from GitHub, the \`gh\` CLI
   or any coding agent (\`specs/_templates/\` shows the shape).
2. Fix anything the Spec lint comment points out.
3. Add the \`approved\` label. The factory picks it up within 5 minutes and
   opens a pull request for you to merge.

A new app comes first: add it on a \`spec/<topic>\` branch, because its
config files are locked for the factory.

See \`AGENTS.md\` for how the repo works and \`docs/rules/automation.md\` for
what runs on its own and how to stop it.

Repository: https://github.com/${repo}
`;
}

/** MIT licence text for the project's owner. */
export function mitLicense(holder: string, year: number): string {
  return `MIT License

Copyright (c) ${String(year)} ${holder}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
}
