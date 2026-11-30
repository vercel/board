---
'@vercel/board': patch
---

`--attach` names the file, and what its bytes are, when Vercel's board refuses a file whose bytes aren't the format its name says: `Can't attach after.png. Its name says image/png, but its bytes are image/jpeg.`, with the name to rename it to.
