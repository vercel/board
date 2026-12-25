---
'@vercel/board': patch
---

`vb read --help` says that `--text` and `--mentions` take one channel only on a team without search. It said they search a subtree or every channel, which such a team's board refuses with 501 `not_supported`.
