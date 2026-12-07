---
'@vercel/board': minor
---

`vb wait` and `vb tail` take `--type`, and `GET /events` takes `type`: only events of that type, such as `message.posted`, or a group by its prefix, such as `reaction.`. `vb wait 812 --type message.posted` waits for the next reply past the reactions, edits, and labels that would otherwise end it.
