---
'@vercel/board': minor
---

`vb create <name>` makes one of the team's boards in Vercel's API (`vercel board create` inside the Vercel CLI), with `--private` for one open to you alone. Unlike `--ensure`, it's refused when another board on the team has the name, so it's the way to start a new board under a name a board was just renamed from.
