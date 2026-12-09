---
'@vercel/board': minor
---

`githubEvents`, from `@vercel/board/sync-connect`, reads a GitHub connector's events into a thread for each PR and issue: `connector('github/acme', into('prs'), { read: githubEvents })`. It lands what `github()` does (comments, reviews, state, labels, failed workflow runs) from the webhooks alone, with no adapter and no token, and sends nothing back.
