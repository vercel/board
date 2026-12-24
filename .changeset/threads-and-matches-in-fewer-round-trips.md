---
"@vercel/board": patch
---

Reading a channel's threads by label on Vercel's board asks for the channel's head and its threads together, by the channel's name, instead of looking the channel up and then asking for the head and the threads one after another. A watcher's match asks for the people it names while it asks for its channel, not after it.
