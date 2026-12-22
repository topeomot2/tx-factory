import { describe, expect, it } from "vitest";
import { approveSpec } from "./specs.ts";

const spec = `---
name: accounts
status: draft
issue: 3
---

# Accounts

### ACC-1: Sign up

### ACC-2: Sign in [draft]

- **Given** an account

### ACC-3: Sign out [draft]
`;

describe("recording the owner's approval", () => {
  it("approves the header and the plan's own requirements only", () => {
    expect(approveSpec(spec, 42, ["ACC-2"])).toBe(`---
name: accounts
status: approved
issue: 42
---

# Accounts

### ACC-1: Sign up

### ACC-2: Sign in

- **Given** an account

### ACC-3: Sign out [draft]
`);
  });

  it("keeps the header of a spec that was approved before", () => {
    const old = spec.replace("status: draft", "status: approved");
    const out = approveSpec(old, 42, ["ACC-2", "ACC-3"]);
    expect(out).toContain("status: approved\nissue: 3\n");
    expect(out).not.toContain("[draft]");
  });

  it("leaves a file without a header alone", () => {
    expect(approveSpec("# No header\nstatus: draft\n", 1, [])).toBe(
      "# No header\nstatus: draft\n",
    );
  });
});
