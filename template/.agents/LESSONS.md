# Planning lessons

What reviews caught that earlier plans missed, as general rules. The
planner and the plan critic read this file. Each lesson is one line: the
rule, then the task it came from. The first ones came with tx-factory.

The orchestrator logs every critic finding and reviewer blocker to
`findings.jsonl` in its state folder on the box. Only the owner promotes a
finding into a lesson here, through a `spec/` PR, and only when it holds
beyond the task that raised it.

## Lessons

- When a value is normalised (lowercased, trimmed), every path that writes,
  reads, counts or clears it uses the normalised value, and a requirement
  proves each path with an input that differs before normalising.
- A rule that applies to everyone ("any wrong password") is proved for the
  case the code is most likely to leave out (an unverified account, an
  unknown email), not only the common one.
- When a requirement must hold on two paths (a fresh database and a
  migrated one), its Proves line checks every observation on each path,
  not some on one and the rest on the other.
- A limit counts only what the rule counts: a request that certainly
  failed, or was refused by the limit itself, does not use a slot, and a
  requirement proves it.
- A time limit says whether its window is rolling or fixed, and its
  requirements check the edges: just inside, exactly at, just past.
- A save that is still pending when the user leaves the page, or that
  comes from an older tab, must not undo newer state or end a newer
  session.
- When a change keeps something working (a page title, an existing link),
  a requirement proves it still works, not only the new behaviour.
