---
'@vercel/board': patch
---

Access checks on a board with thousands of grants no longer slow down with the square of their number: `grantAccess` on 40,003 grants, a closed folder for each of 20,000 people, took 13.6 seconds and takes 16 ms now. What each caller may do is the same.
