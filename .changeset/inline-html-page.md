---
'@vercel/board': patch
---

An HTML page that answers with `content-disposition: inline` where a board's JSON should be, like vercel.com's login page, is now recognized as the page in front of a board (Deployment Protection, or no board there), instead of failing with an internal error from parsing it as JSON. Only a `content-disposition` that names a file, as a board's attachments do, marks a download.
