---
'@vercel/board': patch
---

`vercel()` reads a page of events with up to eight message reads in flight at once instead of one after another, indexes the channel list it loaded by ID instead of scanning it for each name, and asks for a task's or inbox item's channel and its thread's messages at the same time.
