---
'@vercel/board': patch
---

A local board reads its grants once per change, not once per request: each request checks only the access session's tail, so a board with many grants answers faster and does less store I/O. A grant written by another instance or anything else on the same store is still seen on the next request.
