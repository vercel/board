import { FIRST_TASK_PATH } from "./first-task.ts";
import type { Launcher } from "./launcher.ts";
import { agentPrompt, ago, asksFor, firstTaskLine, shows, waitingLine } from "./markdown.ts";
import { ONBOARD_PATH } from "./onboard.ts";
import { duration } from "./overview.ts";
import { slackFor } from "./project.ts";
import { headline, isDone, progress, type Step } from "./setup.ts";

// The page's home, as what it shows: one check of the deployment, put into the words and numbers
// the page draws. The page asks for it and draws it as it comes, so it decides nothing itself.

/** A step, with whether all of it is done. */
export type HomeStep = Step & { done: boolean };

/** One line of a list of numbers: what's counted, then the count as it reads. */
export type Line = { label: string; value: string };

export type HomeView = {
  title: string;
  lede: string;
  /** How many steps are done, of how many. */
  done: number;
  of: number;
  steps: HomeStep[];
  /** What to paste to a coding agent to have it set the factory up, while a step is left. */
  prompt: string | null;
  /** The command that opens this board from a terminal, unless a step already asks for it. */
  inspect: string | null;
  /** What the factory has been doing, once it runs. */
  running: {
    /** What to paste to a coding agent on your machine to have it join. */
    join: string;
    /** Its first task, while the README is still the template's: what to say of it, and where a press starts it, when it's on offer. */
    first: { line: string; start: string | null } | null;
    week: Line[];
    pulls: Line[] | null;
    /** Each repo with where it shows, and its channel with the Slack channel the page suggests to mirror it in, named as the channel is. */
    repos: { repo: string; shows: string; mirror: { channel: string; slack: string } }[];
    /** Asking for another repo: where the page posts it, where the factory is asked as people know it, and the repos to suggest. */
    onboard: { path: string; where: string; suggest: string[] };
    /** How many more repos have the GitHub app, in words, and where the app is added to more. */
    waiting: string;
    install: string | null;
  } | null;
};

/** The home for one check of the deployment, or null while anyone can open it: then the page says nothing about the factory. */
export function homeView({ result, inspect, origin, local, running }: Launcher, now: Date): HomeView | null {
  if (result.open) return null;
  const { steps } = result;
  const { done, of } = progress(steps);
  return {
    ...headline(result),
    done,
    of,
    steps: steps.map((step) => ({ ...step, done: isDone(step) })),
    prompt: running ? null : agentPrompt(origin, local),
    inspect: asksFor(steps, inspect) ? null : inspect,
    running: running ? runningView(running, now) : null,
  };
}

function runningView({ overview, repos, ask, first, join }: NonNullable<Launcher["running"]>, now: Date): NonNullable<HomeView["running"]> {
  const { week, lastReplyAt, pulls } = overview;
  const plus = week.more ? "+" : "";
  return {
    join,
    first: first ? { line: firstTaskLine(first, ask), start: first === "offer" ? FIRST_TASK_PATH : null } : null,
    week: [
      { label: "Threads", value: `${week.threads}${plus}` },
      { label: "Messages", value: `${week.messages}${plus}` },
      { label: "Answered", value: String(week.answered) },
      ...(week.firstReplyMs === null ? [] : [{ label: "First reply in", value: duration(week.firstReplyMs) }]),
      ...(lastReplyAt ? [{ label: "Last reply", value: ago(lastReplyAt, now) }] : []),
    ],
    pulls: pulls
      ? [
          { label: "Open", value: String(pulls.open) },
          { label: "Merged", value: String(pulls.merged) },
          { label: "Closed", value: String(pulls.closed) },
        ]
      : null,
    repos: repos.map((repo) => ({ repo: repo.repo, shows: shows(repo), mirror: { channel: repo.channel, slack: slackFor(repo.channel) } })),
    onboard: { path: ONBOARD_PATH, where: ask.slack ?? ask.channel, suggest: ask.suggest },
    waiting: waitingLine(ask),
    install: ask.install,
  };
}
