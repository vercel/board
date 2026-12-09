import assert from "node:assert/strict";
import { test } from "node:test";
import type { MessageView } from "@vercel/board";
import { initialState, threadsHeld, type State } from "../page/store.ts";

// What this factory's page adds to the board's own, as the sidebar reads it: each channel's latest threads.

const message = (id: string, channel: string, at: string, more: Partial<MessageView> = {}) =>
  ({ id, channel, re: null, text: id, labels: {}, reactions: [], attachments: [], by: { actor: "a", principal: "p", profile: null }, createdAt: `2026-12-08T${at}:00.000Z`, ...more }) as unknown as MessageView;

const holding = (...messages: MessageView[]): State => ({ ...initialState, messages: Object.fromEntries(messages.map((m) => [m.id, m])) });

test("the sidebar lists each channel's threads by where something was last written, a few to a channel, from what the page already holds", () => {
  const state = holding(
    message("old", "web", "10:00"),
    message("newer", "web", "11:00"),
    // A reply brings its thread to the top: it's where the talk is.
    message("old-reply", "web", "12:00", { re: "old" }),
    message("other", "docs", "09:00"),
    // A root that was removed isn't a thread to go to, and a reply whose root the page doesn't hold names none.
    message("gone", "docs", "13:00", { deleted: true } as Partial<MessageView>),
    message("stray", "docs", "14:00", { re: "unloaded" }),
  );
  const ids = (held: Map<string, MessageView[]>) => Object.fromEntries([...held].map(([channel, roots]) => [channel, roots.map((root) => root.id)]));
  assert.deepEqual(ids(threadsHeld(state, 5)), { web: ["old", "newer"], docs: ["other"] });
  assert.deepEqual(ids(threadsHeld(state, 1)), { web: ["old"], docs: ["other"] });
  assert.deepEqual(ids(threadsHeld(holding(), 5)), {});
});

