---
'@vercel/board': patch
---

`vb read <thread key>` reads the thread a `key:<principal>:…` key names, as `vb reply` does, instead of looking for a channel by that name and failing with channel_not_found: no channel's name can hold a `:`.
