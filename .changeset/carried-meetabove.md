---
'@vercel/board': patch
---

A feed's newest events now keep a reaction added or removed with a Slack alias (`+1`, `white_check_mark`) whether its message holds the raw name or its canonical one, and leave out a task's failure once its task is canceled with the same reason. An `actor.seen` record whose profile has uppercase letters now has the profiles above it met.
