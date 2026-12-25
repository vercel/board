---
'@vercel/board': minor
---

Add `registration: 'manual'` on `board()`, along with `deliverSync()` and `pullSyncInbox()`, so hosts that manage dynamic watcher registrations via `board.register()`, `board.matches()`, and `board.ack()` can run `sync` on the same board registration without auto-registration overwriting watchers or `/wake` skipping them.
