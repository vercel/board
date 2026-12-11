---
'@vercel/board': patch
---

A thread you unfollow stays out of your inbox in a channel you follow too. Before, the channel's follow went on bringing every reply in it, so `vb inbox unfollow <thread>` quieted nothing there.

Unfollowing a thread leaves it, whether you followed it or it reached you by its channel alone: `inbox.unfollow({ thread })` answers `false` only when you had left it already. The channel still brings what's written beside it. Posting in the thread, a mention there, or `inbox.follow({ thread })` is the way back in. A new `inbox` conformance check holds a backend to it.
