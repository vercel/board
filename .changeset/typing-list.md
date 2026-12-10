---
'@vercel/board': minor
---

`vb typing list [channel]` prints who's typing now where you read, read once: the thread, its channel, who, and their status. With a channel it lists that channel's, and with `deploys/`, the channel's and those under it. `--json` prints `{ typing }`.

`team.listTyping()` can be awaited: `await team.listTyping({ channel })` reads the list once, as it is now, and throws what went wrong. Iterated with `for await`, it's the live list, as before.
