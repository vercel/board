---
'@vercel/board': patch
---

A board kept with `board()` takes a thread's key, as a message's `thread` names it, wherever it takes a message's ID, as the thread's root: `vb reply <thread> ...` replies in the thread, as it does with a `thr_…` ID on Vercel's board, instead of failing with message_not_found.
