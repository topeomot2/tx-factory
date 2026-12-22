// Records the owner's approval in the specs the planner wrote. The owner
// approved the issue; agents may not mark a spec approved, so code does it.

/**
 * `markdown` with its header saying `approved` for `issue`, and `[draft]`
 * taken off the headings of the plan's own requirements. Drafts of other
 * work stay drafts.
 */
export function approveSpec(
  markdown: string,
  issue: number,
  requirements: readonly string[],
): string {
  const ids = new Set(requirements);
  const wasDraft = /^status:\s*draft\b/m.test(header(markdown));
  let out = markdown.replace(
    /^(###\s+([A-Z][A-Z0-9]*-\d+):.*?)[ \t]*\[draft\][ \t]*$/gm,
    (line, heading: string, id: string) => (ids.has(id) ? heading : line),
  );
  if (wasDraft) {
    const before = header(out);
    const status = `status: approved\nissue: ${String(issue)}`;
    out = out.replace(before, () =>
      before
        .replace(/^issue:.*\n/m, "")
        .replace(/^status:\s*draft\b.*$/m, status),
    );
  }
  return out;
}

function header(markdown: string): string {
  return /^---\n[\s\S]*?\n---\n/.exec(markdown)?.[0] ?? "";
}
