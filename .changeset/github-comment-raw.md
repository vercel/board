---
'@vercel/board': patch
---

`GitHubEvent`'s `raw` on a new or edited comment is typed as what it is: the Chat SDK adapter's message (`{ type, comment, repository, prNumber, threadType }`, as `GitHubCommentRaw`), not GitHub's webhook payload. A deleted comment's `raw` is still the webhook payload. Code that read `raw.pull_request` or `raw.issue` on a comment always got `undefined`, and now fails to type-check.
