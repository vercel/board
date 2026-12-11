---
'@vercel/board': patch
---

`vb tasks complete`, `fail`, `block`, and `cancel` read the result or reason from stdin when it's `-`, as `post` and `reply` read their text, instead of storing a literal `-`.
