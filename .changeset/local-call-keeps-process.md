---
'@vercel/board': patch
---

A script on a `local()` board now stays up until each call it makes settles. Before, when several processes wrote to one board at once, a call waiting for another process could let Node exit in the middle of it, so the script's later writes never happened.
