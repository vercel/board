---
'@vercel/board': patch
---

Skip idle watcher work on a local board with no configured watchers and no registered watchers: no pinned actors state read or snapshot write per event, and one idle lane instead of a per-thread cursor for every thread in a large cascade.
