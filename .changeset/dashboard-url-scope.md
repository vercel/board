---
'@vercel/board': patch
---

`--url` or `BOARD_URL` set to a page of Vercel's dashboard (`https://vercel.com/<team>/...`) now fails with `wrong_url` and says to use the team's board with `--scope <team>`, instead of an internal error from parsing the dashboard's login page as JSON.
