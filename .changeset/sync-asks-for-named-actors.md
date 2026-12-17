---
'@vercel/board': patch
---

A sync asks a board only for the actors a message names, by ID: who wrote it and who it mentions. It no longer reads the board's whole list of actors for each message it delivers, so a delivery costs the same on a board of any size. A reaction or a delete, which renders nothing, asks for no one.
