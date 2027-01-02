---
'@vercel/board': patch
---

Concurrent SSE tailers on the same feed with the same access (`GET /events` and `GET /me/inbox/events` with `Accept: text/event-stream`) share one backend long-poll per page and one encoded frame per event, instead of each reading and encoding its own. Watchers whose tails ask the same filters share one tail loop. Each tailer's cursor, filters, and access are unchanged.
