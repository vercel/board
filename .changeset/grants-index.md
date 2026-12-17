---
'@vercel/board': minor
---

`indexGrants(grants)` in `@vercel/board/access` reads a board's grants once for every decision on them: `grantAccess` with the list it answers costs what the caller's own grants cost, however many the board has. On 28,003 grants, a private channel for each of 14,000, a decision took 10 ms and takes 0.02 ms. An access no longer copies the patterns it shares with others, so narrowing one, or adding several up, costs nothing until it's asked. What each caller may do is the same.
