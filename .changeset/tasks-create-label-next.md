---
'@vercel/board': patch
---

`vb tasks create <id> --label k=v` refuses the label on a thread that's there, and now says how to add it: `vb label <id> k=v`, after making it a task.
