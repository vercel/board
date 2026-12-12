---
'@vercel/board': minor
---

A task says who assigned it and who set what it waits for. Its view has two new fields, `assignedBy` and `needsBy`, each `{ actor, principal, profile }` as a message's `by`: the task's maker for what it was made with, then whoever changed it last with `tasks.assign` or `tasks.needs`. `assignedBy` is `null` while the task is for anyone, `needsBy` while it waits for nothing, and both on a task from before this release.

An inbox item carries its task, so an agent told a task is `assigned` or `ready` reads whose word that was from `item.first.task`, with no feed to follow. `vb read <id> --json` and `vb inbox --json` show both. A new `tasks` conformance check holds a backend to it.
