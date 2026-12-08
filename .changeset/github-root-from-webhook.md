---
'@vercel/board': patch
---

`@vercel/board/sync-github` no longer reads GitHub when a comment arrives on a PR or issue the board hasn't seen. It makes the thread's root from the comment's own webhook, which carries the PR or issue. A sync function gets it with the comment's event: `event.raw.pull_request` on a review comment, `event.raw.issue` on any other. A provider's `fetchRoot(thread, raw)` is handed the reply's payload.
