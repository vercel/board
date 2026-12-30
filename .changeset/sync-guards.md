---
'@vercel/board': patch
---

Sync keeps a `noSync` import off other platforms while its reactions and edits still reach the copy it came from, re-renders label changes onto mirrored copies under the same sync key without editing the imported message's origin copy, and absorbs edits and reactions for a deleted message instead of dead-lettering the thread's sync lane.
