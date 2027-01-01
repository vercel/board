---
'@vercel/board': patch
---

`vb(team.as('fixer'), …, { claims })` asks your `claims` store for `fixer`, the profile the handle writes as, where it asked for `null` unless the command had `--as fixer`. A store kept by profile no longer mixes up the claims of two handles. A claim your store kept under `null` for such a handle isn't found after you upgrade: settle it before, or claim the task again once its lease ends.
