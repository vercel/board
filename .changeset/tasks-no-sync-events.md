---
'@vercel/board': patch
---

`vb tasks <verb> --no-sync` on any verb but `create` says why it's refused: a task's events post nothing to sync, and its thread syncs as its root does.
