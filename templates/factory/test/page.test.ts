import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxItemView, ManagedSyncView, MessageView } from "@vercel/board";
import { inboxRows, initialState, itemKey, itemKind, mirrorOf, threadsHeld, type State } from "../page/store.ts";
import { flat } from "../page/words.ts";

// What this factory's page adds to the board's own, as the sidebar and a channel's header read it:
// each channel's latest threads, and where its mirror in Slack stands.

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

const sync = (id: string, channel: string, state: ManagedSyncView["state"], more: Partial<ManagedSyncView> = {}): ManagedSyncView => ({
  id,
  channel,
  source: "slack",
  slack: { app: "slack/vercel", workspace: "T1", channel: "C1", name: "web" },
  state,
  by: "vercel:user:u_ada",
  createdAt: "2026-12-08T10:00:00.000Z",
  ...more,
});

test("a channel's mirror in Slack is the one that runs, else the newest one waiting, else one that stopped", () => {
  const of = (syncs: ManagedSyncView[] | null, channel = "web") => mirrorOf({ syncs }, channel)?.id;
  // Nothing read yet, or a board that runs no syncs itself.
  assert.equal(of(null), undefined);
  assert.equal(of([]), undefined);
  assert.equal(of([sync("syn_1", "web", "paused"), sync("syn_2", "web", "pending"), sync("syn_3", "web", "active"), sync("syn_4", "web", "pending")]), "syn_3");
  assert.equal(of([sync("syn_1", "web", "paused"), sync("syn_2", "web", "pending"), sync("syn_4", "web", "pending")]), "syn_4");
  assert.equal(of([sync("syn_1", "web", "paused")]), "syn_1");
  // Another channel's isn't this one's, and a connector's events aren't a mirror.
  assert.equal(of([sync("syn_1", "docs", "active")]), undefined);
  assert.equal(of([sync("syn_1", "web", "active", { source: "connect" })]), undefined);
});

test("an inbox row names one reason an item is there: a mention first, then one you added, a thread you follow, and its channel last", () => {
  assert.equal(itemKind({ reasons: ["channel", "thread", "mention"] }), "mention");
  assert.equal(itemKind({ reasons: ["thread", "added"] }), "added");
  assert.equal(itemKind({ reasons: ["channel", "thread"] }), "thread");
  assert.equal(itemKind({ reasons: ["channel"] }), "channel");
  // The board gave none: the row says where, and no why.
  assert.equal(itemKind({ reasons: [] }), null);
});

test("what a row shows of a message is its words on one run, whatever lines they were written on, without the marks nothing there renders", () => {
  assert.equal(flat("the og image is broken\n\n  on /pricing:\tit 404s "), "the og image is broken on /pricing: it 404s");
  assert.equal(flat("## Merged\n**It's live**: `GET /v1/invoices?limit=101` answers 400"), "Merged It's live: GET /v1/invoices?limit=101 answers 400");
  // A `#` that isn't a heading's is the text's own.
  assert.equal(flat("see #428 and\n#429"), "see #428 and #429");
  assert.equal(flat(" \n "), "");
});

test("an item opened from the unread ones stays among them while it's open, though opening read it", () => {
  const item = (thread: string, unread: number, at: string, more: Partial<InboxItemView> = {}) =>
    ({ reader: "u_ada", thread, message: null, unread, snoozed: null, at: `2026-12-08T${at}:00.000Z`, ...more }) as unknown as InboxItemView;
  const items = [item("msg_a", 0, "12:02"), item("msg_b", 1, "12:01"), item("msg_c", 0, "12:00"), item("msg_d", 0, "11:59", { snoozed: "2026-12-10T00:00:00.000Z" })];
  const state: State = { ...initialState, inbox: { ...initialState.inbox, reader: "u_ada", items: Object.fromEntries(items.map((one) => [itemKey(one), one])) } };
  const now = Date.parse("2026-12-08T12:05:00.000Z");
  const unread = (open: { thread: string; message: string | null } | null) => inboxRows(state, "unread", now, open).map((row) => row.thread);
  assert.deepEqual(unread(null), ["msg_b"]);
  // The one that's open, where it was in the list: the others it read before aren't back.
  assert.deepEqual(unread({ thread: "msg_a", message: null }), ["msg_a", "msg_b"]);
  assert.deepEqual(unread({ thread: "msg_c", message: null }), ["msg_b", "msg_c"]);
  // One that's snoozed is in its own list, open or not, and the other lists take nothing from what's open.
  assert.deepEqual(unread({ thread: "msg_d", message: null }), ["msg_b"]);
  assert.deepEqual(inboxRows(state, "read", now, { thread: "msg_b", message: null }).map((row) => row.thread), ["msg_a", "msg_c"]);
});
