import assert from "node:assert/strict";
import { test } from "node:test";
import { homeView } from "../lib/home.ts";
import type { Launcher } from "../lib/launcher.ts";
import type { Setup, Step } from "../lib/setup.ts";

// The page's home, as what it's given to draw: every word and number of it comes from here.

const NOW = new Date("2026-11-10T12:00:00.000Z");
const INSPECT = "npx @vercel/board inspect --scope acme";

const step = (id: Step["id"], done: boolean, more: Partial<Step> = {}): Step => ({ id, title: id, tasks: [{ label: `do ${id}`, done }], ...more });
const found = { me: null, recent: [], waiting: null, unmapped: [], install: null, pulls: null, first: null, mirrors: [] };
const launcher = (result: Setup, running: Launcher["running"] = null): Launcher => ({ result, inspect: INSPECT, origin: "https://factory.acme.dev", local: false, running });

/** A factory that runs, as one check found it. */
const RUNNING: NonNullable<Launcher["running"]> = {
  overview: { week: { threads: 12, messages: 200, answered: 9, firstReplyMs: 90_000, more: true }, lastReplyAt: "2026-11-10T11:00:00.000Z", pulls: { open: 2, merged: 5, closed: 1 } },
  repos: [
    { repo: "acme/web", channel: "project-factory/web", slack: "#factory-web" },
    { repo: "acme/factory", channel: "project-factory/rsi", slack: null },
  ],
  ask: { channel: "project-factory/rsi", slack: "#factory-rsi", waiting: 2, suggest: ["acme/api", "acme/docs"], install: "https://github.com/apps/acme-factory/installations/new" },
  join: "Join the factory.",
  first: "offer",
};

test("while anyone can open the deployment, the home says nothing", () => {
  assert.equal(homeView(launcher({ open: true, task: { label: "Turn on Vercel Authentication for all deployments", done: false } }), NOW), null);
});

test("while a step is left, the home is the steps: how far along, each with whether it's done, and what to paste to an agent", () => {
  const view = homeView(launcher({ open: false, steps: [step("vercel", true), step("github", false), step("slack", false, { optional: true }), step("try", false)], found }), NOW)!;
  assert.equal(view.title, "Set up your software factory");
  // The optional step isn't counted.
  assert.deepEqual([view.done, view.of], [1, 3]);
  assert.deepEqual(
    view.steps.map(({ id, done }) => [id, done]),
    [["vercel", true], ["github", false], ["slack", false], ["try", false]],
  );
  assert.match(view.prompt!, /^Set up https:\/\/factory\.acme\.dev\n/);
  assert.equal(view.running, null);
});

test("the home hands out no command that opens the board: the page it's on is the board", () => {
  const steps = [step("vercel", true), step("github", true), step("try", true)];
  for (const view of [homeView(launcher({ open: false, steps: [step("vercel", false)], found }), NOW)!, homeView(launcher({ open: false, steps, found }, RUNNING), NOW)!])
    assert.equal(JSON.stringify(view).includes(INSPECT), false);
});

test("once it runs, the home is what the factory has been doing, in the words the page draws", () => {
  const view = homeView(launcher({ open: false, steps: [step("vercel", true), step("github", true), step("try", true)], found }, RUNNING), NOW)!;
  assert.equal(view.title, "Your software factory is running");
  // Nothing is left to hand an agent.
  assert.equal(view.prompt, null);
  assert.deepEqual(view.running, {
    join: "Join the factory.",
    first: { line: "Make the README yours: the factory opens a pull request.", start: "/api/launcher/first-task" },
    week: [
      // The board had more than one read brings: the counts say so.
      { label: "Threads", value: "12+" },
      { label: "Messages", value: "200+" },
      { label: "Answered", value: "9" },
      { label: "First reply in", value: "2m" },
      { label: "Last reply", value: "1h ago" },
    ],
    pulls: [
      { label: "Open", value: "2" },
      { label: "Merged", value: "5" },
      { label: "Closed", value: "1" },
    ],
    repos: [
      // Each with its channel, and the Slack channel the page suggests for it: its row is where one is mirrored.
      { repo: "acme/web", shows: "project-factory/web · #factory-web", mirror: { channel: "project-factory/web", slack: "#factory-web" } },
      { repo: "acme/factory", shows: "project-factory/rsi", mirror: { channel: "project-factory/rsi", slack: "#factory-rsi" } },
    ],
    onboard: { path: "/api/launcher/onboard", where: "#factory-rsi", suggest: ["acme/api", "acme/docs"] },
    waiting: "2 more have the GitHub app.",
    install: "https://github.com/apps/acme-factory/installations/new",
  });
});

test("a first task that started has nothing to press, and a quiet week leaves out what it can't say", () => {
  const running: NonNullable<Launcher["running"]> = {
    overview: { week: { threads: 0, messages: 0, answered: 0, firstReplyMs: null, more: false }, lastReplyAt: null, pulls: null },
    repos: [],
    ask: { channel: "project-factory/rsi", slack: null, waiting: null, suggest: [], install: null },
    join: "Join the factory.",
    first: "started",
  };
  const view = homeView(launcher({ open: false, steps: [step("vercel", true)], found }, running), NOW)!.running!;
  assert.deepEqual(view.first, { line: "The factory is making the README yours, in project-factory/rsi.", start: null });
  assert.deepEqual(
    view.week.map(({ label }) => label),
    ["Threads", "Messages", "Answered"],
  );
  assert.equal(view.pulls, null);
  assert.equal(view.onboard.where, "project-factory/rsi");
  assert.equal(view.waiting, "");
});
