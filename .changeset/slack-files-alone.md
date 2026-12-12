---
'@vercel/board': patch
---

A message that is only a file Slack shows in no message (a PDF, a video), with no text, reaches Slack: the app posts its author's name, then the file under it. Under its author's name it was posted with an empty text, which Slack refuses, so neither arrived.
