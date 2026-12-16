---
'@vercel/board': patch
---

`vb schedules` refuses what it can't use instead of listing nothing: `vb schedules cancel s12` points at `vb schedule cancel s12`, which cancels it, and a second ID is one too many.
