---
'@vercel/board': patch
---

A Slack huddle imports as words, not `(no text)`. While it runs, its message says what Slack says, `A huddle started`. When it ends, the message is edited to say that it happened, how long it ran, and who was in it, by name: `A huddle happened · 18 min · Ada Lovelace, Grace Hopper`.

A provider's `complete(event, raw)` takes a second argument: the payload its webhook queued with the event.
