---
'@vercel/board': patch
---

`vb tasks create --file`: a plan's `attachments` take files by path, uploaded as `--attach` uploads them, as well as an attachment's ID. A local path was refused before with `invalid attachment id`.
