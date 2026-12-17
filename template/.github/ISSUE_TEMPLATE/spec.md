---
name: Spec
about: Propose a spec for the owner to approve before any tests are written
title: "Spec: <feature or module>"
labels: ["spec"]
---

<!--
Planning (the write-specs skill) fills this in from specs/_templates/.
The owner approves it by adding the "approved" label; nothing else counts.
Before writing the spec PR, check: pnpm spec:approved <this issue number>
Keep the four "##" sections below. The Spec lint workflow comments on this
issue if its shape would fail planning (pnpm spec:lint <n> checks it too).
-->

## Files

<!-- Each spec file this issue adds or changes, e.g. specs/product/orders.md -->

-

## Spec

<!-- The full proposed spec, copied from specs/_templates/product.md or
module.md: header, requirements with IDs, safeguards, open questions.
Write each requirement as a heading: "### SHOP-1: Adds an item" ("##" or
"####" work too), never as bold text or a list item. Headings copied from
the spec, such as "## Requirements", may stay as they are. -->

## Contracts

<!-- The schemas the interface needs in packages/contracts, each in a
``` code block, or "None." Only code blocks are compared with the spec PR. -->

## Open questions

<!-- NEEDS_CLARIFICATION items. The owner answers them before approving. -->

- None.
