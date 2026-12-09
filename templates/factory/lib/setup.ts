import type { Board, ChannelsPage, MessageView } from "@vercel/board";
import { byAgent } from "../agent/lib/identity.ts";
import { FIRST_TASK_LABEL, FIRST_TASK_PATH, firstTask, type FirstTask } from "./first-task.ts";
import { githubScope, ownRepo } from "./github.ts";
import { projectOf, slackFor, type Project } from "./project.ts";

// The launcher's steps: each is a short list of tasks, checked from this deployment as it is now.
// Nothing here writes anything.

/** Where a task sends you: a page of the dashboard, or a file on GitHub. */
export type Link = { href: string; label: string };

/** What helps do a task: one short line, a link that reads on after it, and the commands to run. */
export type Help = { hint?: string; link?: Link; commands?: string[]; action?: Action; mirror?: Offer };

/** Something the page does when asked, with a POST to one of its own routes. */
export type Action = { label: string; path: string };

/**
 * A channel the page offers to mirror in Slack: the Slack channel it suggests, which whoever
 * presses can change, and the commands that ask the board for the same from a terminal, in order.
 */
export type Offer = { channel: string; slack: string; commands: string[] };

/**
 * A channel mirrored in a Slack channel by a sync the board runs itself: where it stands, and why
 * when it isn't running. `slack` is the Slack channel as people write it (`#factory-rsi`), or its
 * ID when the board kept no name for it.
 */
export type Mirror = { id: string; channel: string; slack: string; state: "pending" | "active" | "paused"; reason?: string };

/**
 * One task of a step, named for what to do ("Create a GitHub connector") whether it's done or not. A
 * name in its label (a channel, a repo, a connector) goes in backticks, and stands out on the page.
 */
export type Task = { label: string; done: boolean } & Help;

export type StepId = "vercel" | "github" | "slack" | "try";

/** What Vercel Connect needs to mint a GitHub token for some repos alone. */
type Scope = NonNullable<ReturnType<typeof githubScope>>;

/** A step is done once each of its tasks is. An optional one never holds up the rest. */
export type Step = { id: StepId; title: string; optional?: boolean; tasks: Task[] };

export const isDone = (step: Step) => step.tasks.every((task) => task.done);

/** What the launcher shows: its steps, or while strangers can open this deployment, only how to protect it. */
export type Setup = { open: false; steps: Step[]; found: Found } | { open: true; task: Task };

/** This deployment on its board: who it writes as, and what it may do there, by channel pattern. */
export type Me = { principal: string; can: Record<string, readonly string[]> };

/**
 * What the checks came across on the way, for the page to show once the factory runs: this
 * deployment on its board (null when it can't use it), the latest messages in its channels, how
 * many repos its GitHub app is on that come into no channel (null when that couldn't be told) and
 * which, by name, for the page to suggest, where on GitHub that app is added to more repos (null
 * when its name couldn't be told), the pull requests the factory itself opened in its repos, by
 * where they stand (null when GitHub didn't say), and where its first task stands (null when
 * there's none to offer), and the channels the board mirrors in Slack (none when it wasn't asked).
 */
export type Found = { me: Me | null; recent: MessageView[]; waiting: number | null; unmapped: string[]; install: string | null; pulls: Pulls | null; first: FirstTask; mirrors: Mirror[] };

/** Pull requests, counted by where they stand: a draft is open, and closed means closed without merging. */
export type Pulls = { open: number; merged: number; closed: number };

/** How many messages one read of the factory's channels asks for. */
export const READ = 200;

/** Where setup stands: how many of the steps that aren't optional are done, and whether that's all of them. */
export function progress(steps: Step[]): { done: number; of: number; running: boolean } {
  const required = steps.filter((step) => !step.optional);
  const done = required.filter(isDone).length;
  return { done, of: required.length, running: done === required.length };
}

/** What a factory is, in a line: under the page's title while it's being set up, and what a browser shows for the page. */
export const ABOUT = "An agent that takes your team's issues to pull requests.";

/** What the launcher says first, as a page and as markdown. */
export function headline(setup: Setup): { title: string; lede: string } {
  if (setup.open) return { title: "Protect this deployment first", lede: "The setup shows once only your team can open this page." };
  return progress(setup.steps).running
    ? { title: "Your software factory is running", lede: "Bring it issues, threads, and questions." }
    : { title: "Set up your software factory", lede: ABOUT };
}

type Env = Record<string, string | undefined>;

/** What the board syncs, as its route configures it: the checks look for these. */
export type Synced = {
  connectors: { github: string };
  repoChannels: Record<string, string>;
  /** The board's name, or null for the team's default board. */
  board: string | null;
  /** This factory's own channel on the board: it hears that one and the ones under it. */
  home: string;
};

/** What the checks reach: the environment, the network, and the board. Tests pass their own. */
export type Deps = {
  env: Env;
  synced: Synced;
  /** The host the checks were asked on: what strangers could reach. Production's when unknown. */
  host?: string | null;
  fetch: typeof fetch;
  /** This deployment's OIDC token. */
  oidc(): Promise<string>;
  /** A Connect connector's app token, or with `scope`, one for those GitHub repos alone. */
  connect(connector: string, scope?: Scope): Promise<string>;
  /** AI Gateway's balance, in dollars. */
  credits(): Promise<number>;
  /** Who this deployment is on its board, and what it may do there, by channel pattern. Rejects with the board's own error when it can't use it. */
  me(): Promise<Me>;
  /** The board's latest messages in a channel, or with a trailing `/` in it and every channel under it, newest last. */
  messages(query: { channel: string; limit: number }): Promise<MessageView[]>;
  /** The roots of the latest threads in a channel that carry a label, one per thread however many replies it has, the last active last. */
  threads(query: { channel: string; label: string[]; limit: number }): Promise<MessageView[]>;
  /** The channels the board mirrors in Slack itself, oldest first. One read: a board keeps a hundred syncs at most. */
  syncs(): Promise<Mirror[]>;
  /** A file of this factory as it was deployed, by its path from the project's root, to link to its lines. Nothing when it can't be read. */
  source(file: string): string | undefined;
};

const TITLES: Record<StepId, string> = { vercel: "Vercel", github: "GitHub", slack: "Slack", try: "Try it" };

const step = (id: StepId, tasks: Task[], optional = false): Step => ({ id, title: TITLES[id], ...(optional ? { optional } : {}), tasks });

const done = (label: string, help: Help = {}): Task => ({ label, done: true, ...help });
const todo = (label: string, help: Help = {}): Task => ({ label, done: false, ...help });

/** Names, as a label carries them. */
const named = (...names: string[]) => names.map((name) => `\`${name}\``).join(", ");

/** One command that creates the GitHub connector for this project and sends its webhooks to the board, from any directory. */
const createConnector = (connector: string, project: Project) =>
  `vercel connect create github --name ${connector.split("/")[1] ?? "factory"} --triggers --trigger-project ${project?.name ?? "<project>"} --trigger-path /api/board/webhooks/github${project ? ` --scope ${project.team}` : ""}`;

/**
 * A connector that's on this team for another project: Connect refuses this project its tokens, and
 * refuses to create it again. So the task is to attach it, with this project as one of the places its
 * webhooks go, or to give this factory's another name.
 */
const taken = (error: unknown) => (error as { code?: string } | null)?.code === "forbidden";

function attach(deps: Deps, connector: string, project: Project): Task {
  return todo(`Attach ${named(connector)} to this project`, {
    hint: "It's on this team for another project.",
    ...sourceLink(deps, FACTORY_FILE, "Use another name", (lines) => lines.findIndex((line) => line.startsWith("export const connectors"))),
    commands: [`vercel connect attach ${connector} --triggers --trigger-path /api/board/webhooks/github${project ? ` --project ${project.name} --scope ${project.team}` : ""}`],
  });
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).split("\n")[0]!.slice(0, 200);

/** Where the project's settings are, from its OIDC token's claims. */
function dashboard(project: Project) {
  const base = project ? `https://vercel.com/${project.team}/${project.name}` : "https://vercel.com/dashboard";
  return { base, settings: (path: string) => (project ? `${base}/settings/${path}` : base), team: project ? `https://vercel.com/${project.team}` : base };
}

/**
 * Whether `host` turns strangers away, or why that couldn't be told: asked from outside, without
 * credentials. It asks for a static file, so an open deployment answers without rendering a page that
 * asks again.
 */
export async function closed(host: string | undefined, request: typeof fetch): Promise<boolean | Error> {
  if (!host) return new Error("no host to check");
  const status = await request(`https://${host}/icon.svg`, { redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(10_000) }).then(
    (response) => response.status,
    (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
  );
  if (status instanceof Error) return status;
  return status === 401 || status === 403 || (status >= 300 && status < 400);
}

/** Signing in on your machine. */
const signIn = () => todo("Link this directory, then restart the dev server", { commands: ["vercel link", "vercel env pull"] });

/** Your machine: `vercel env pull` writes VERCEL_ENV=development, so that counts too. */
export const isLocal = (env: Env) => !env.VERCEL_ENV || env.VERCEL_ENV === "development";

/** The files a person edits, from the project's root: the repos the board brings in, and beside them its connector. */
export const CHANNELS_FILE = "app/api/board/[[...path]]/channels.ts";
export const FACTORY_FILE = "app/api/board/[[...path]]/factory.ts";

/**
 * One of those files in this factory's own repo on GitHub, on the branch it was deployed from, opened
 * on the line `find` picks (counted from 0, -1 for none). People edit them, so the line is looked up
 * in what was deployed, never remembered; when it isn't found, the link opens the file. Nothing off a
 * deployment from Git.
 */
function sourceLink(deps: Deps, file: string, label: string, find: (lines: string[]) => number): { link?: Link } {
  const own = ownRepo(deps.env);
  if (!own) return {};
  const source = deps.source(file);
  const line = (source === undefined ? -1 : find(source.split("\n"))) + 1;
  const path = file.split("/").map(encodeURIComponent).join("/");
  return { link: { href: `https://github.com/${own}/blob/${deps.env.VERCEL_GIT_COMMIT_REF || "main"}/${path}${line ? `#L${line}` : ""}`, label } };
}

/** A channel's place on the factory's page, which is the board: its own path there. */
export const channelPath = (channel: string) => `/c/${channel}`;

/** The command that opens the board in a browser, as whoever runs it: on `team`, when it's known, and by its name when it has one. */
export const inspectCommand = (team: string | undefined, board: string | null) =>
  `npx @vercel/board inspect${team ? ` --scope ${team}` : ""}${board ? ` --name ${board}` : ""}`;

/**
 * The commands that ask the board to mirror a channel in a Slack channel, through Vercel's Slack
 * app, as whoever runs them. The channel is made first: a sync makes none, and a new factory has
 * posted nothing in its own yet. One that's there is left as it is.
 */
export const mirrorCommands = (team: string | undefined, board: string | null, channel: string, slack: string) => {
  const on = `${team ? ` --scope ${team}` : ""}${board ? ` --name ${board}` : ""}`;
  return [`npx @vercel/board channels create ${channel}${on}`, `npx @vercel/board sync ${channel} slack/vercel:${slack}${on}`];
};

/** The steps, in order. While strangers can open this deployment, or that can't be told, only how to protect it. */
export async function setup(deps: Deps): Promise<Setup> {
  const local = isLocal(deps.env);
  const token = await deps.oidc().catch(() => null);
  const project = token ? projectOf(token) : null;
  if (!local) {
    const shut = await closed(deps.host ?? deps.env.VERCEL_PROJECT_PRODUCTION_URL, deps.fetch);
    if (shut instanceof Error) return { open: true, task: todo("Couldn't check that this deployment is protected", { hint: message(shut) }) };
    if (!shut) {
      const link = { href: dashboard(project).settings("deployment-protection"), label: "Open Deployment Protection" };
      return { open: true, task: todo("Turn on Vercel Authentication for all deployments", { link }) };
    }
  }
  const vercel = await vercelStep(deps, local, project);
  const found: Found = { me: vercel.me, recent: [], waiting: null, unmapped: [], install: null, pulls: null, first: null, mirrors: [] };
  const [connected, mirrored] = [githubStep(deps, project, found), slackStep(deps, project, found)];
  const [github, slack, tryIt] = await Promise.all([connected, mirrored, tryStep(deps, project, found, connected, mirrored)]);
  return { open: false, steps: [vercel.step, github, slack, tryIt], found };
}

/** Protected, on the team's board, with AI Gateway. `me` is this project on the board, or null when it can't use it. */
async function vercelStep(deps: Deps, local: boolean, project: Project): Promise<{ step: Step; me: Me | null }> {
  const links = dashboard(project);
  const signedOut = local && !deps.env.VERCEL_OIDC_TOKEN;
  const tasks: Task[] = [];
  if (!local) {
    tasks.push(done("Turn on Deployment Protection"));
    if (!project) {
      tasks.push(todo("Turn on OIDC Federation, then redeploy", { link: { href: links.settings("security"), label: "Open Security settings" } }));
      return { step: step("vercel", tasks), me: null };
    }
  }

  // Signed out on your machine: said once, here, whatever else works. The board can answer through
  // your own login while Connect and AI Gateway still wait on the project's token.
  if (signedOut) tasks.push(signIn());

  // The board is the team's, in Vercel's API. A team has one once someone on it has opened it.
  const OPEN_BOARD = "Open the team's board once";
  const access = await deps.me().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  if (access instanceof Error) {
    const refused = ["board_not_granted", "no_board"].includes((access as { code?: string }).code ?? "");
    if (signedOut) tasks.push(todo(OPEN_BOARD));
    else if (refused) tasks.push(todo(OPEN_BOARD, { commands: [inspectCommand(project?.team, deps.synced.board)] }));
    else tasks.push(todo("Couldn't reach the team's board", { hint: message(access) }));
  } else {
    tasks.push(done(OPEN_BOARD));
    // A board lets every project on its team sync unless someone narrowed its grants: then it's theirs to widen.
    const syncs = Object.values(access.can).some((can) => can.includes("sync"));
    if (!syncs) tasks.push(todo("Let this project sync on the board", { hint: "Its grants were narrowed. Whoever manages the board can widen them." }));
  }

  const balance = await deps.credits().catch((error: unknown) => error);
  // A prepaid team's balance runs down to zero; a team billed for usage shows it as negative.
  const CREDITS = "Add AI Gateway credits";
  if (typeof balance === "number" && balance !== 0) tasks.push(done(CREDITS));
  else if (balance === 0) tasks.push(todo(CREDITS, { link: { href: `${links.team}/~/ai`, label: "Open AI Gateway" } }));
  else if (signedOut) tasks.push(todo(CREDITS));
  else tasks.push(todo("Couldn't reach AI Gateway", { hint: message(balance) }));

  return { step: step("vercel", tasks), me: access instanceof Error ? null : access };
}

type Repo = { full_name: string };

/**
 * The pull requests an app opened in `repos`, counted by GitHub in one request. The factory's own
 * never come into the board (it would review itself), so the board can't count them. Only in
 * `repos`: a team may use the same app elsewhere.
 */
async function pullsBy(api: (path: string, init?: RequestInit) => Promise<Response>, app: string, repos: string[]): Promise<Pulls | null> {
  if (!repos.length) return null;
  const theirs = `is:pr author:app/${app} ${repos.map((repo) => `repo:${repo}`).join(" ")}`;
  const response = await api("/graphql", {
    method: "POST",
    body: JSON.stringify({
      query:
        "query($open: String!, $merged: String!, $closed: String!) { open: search(query: $open, type: ISSUE) { issueCount } merged: search(query: $merged, type: ISSUE) { issueCount } closed: search(query: $closed, type: ISSUE) { issueCount } }",
      variables: { open: `${theirs} is:open`, merged: `${theirs} is:merged`, closed: `${theirs} is:closed is:unmerged` },
    }),
  });
  const data = ((await response.json()) as { data?: Partial<Record<keyof Pulls, { issueCount?: unknown } | null>> }).data;
  const [open, merged, closed] = (["open", "merged", "closed"] as const).map((state) => data?.[state]?.issueCount);
  return typeof open === "number" && typeof merged === "number" && typeof closed === "number" ? { open, merged, closed } : null;
}

/** What GitHub answers for the repos an app is on: how many in all, and one page of them. */
type Installed = { total_count: number; repositories: Repo[] };

/** How many pages of an app's repos one check reads, 100 to a page. Past that, it knows the first thousand. */
const REPO_PAGES = 10;

/**
 * The repos an app is on. The first page says how many there are, and the rest are read together.
 * A later page that fails costs only what came after it: the first page is all a small factory
 * needs, and with fewer repos than GitHub counted, the checks know they didn't read them all.
 */
async function installed(api: (path: string) => Promise<Response>): Promise<Installed> {
  const page = async (number: number) => {
    const response = await api(`/installation/repositories?per_page=100&page=${number}`);
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    return (await response.json()) as Installed;
  };
  const first = await page(1);
  const pages = Math.min(Math.ceil(first.total_count / 100), REPO_PAGES);
  const rest = await Promise.allSettled(Array.from({ length: Math.max(pages - 1, 0) }, (_, i) => page(i + 2)));
  const repositories = [...first.repositories];
  for (const read of rest) {
    if (read.status === "rejected") break;
    repositories.push(...read.value.repositories);
  }
  // A repo added between two reads can show on two pages: it's one repo, for the names and for the count.
  const once = [...new Map(repositories.map((repo) => [repo.full_name, repo])).values()];
  return { total_count: first.total_count, repositories: once };
}

/** The connector, the repos its app is on, and among them this factory's own, which the agent changes to improve itself. */
async function githubStep(deps: Deps, project: Project, found: Found): Promise<Step> {
  const connector = deps.synced.connectors.github;
  const own = ownRepo(deps.env);
  const CONNECT = "Create a GitHub connector";
  const INSTALL = "Install its app on your repos";
  const write = (repo: string) => `Let the app write to ${named(repo)}`;
  const token = await deps.connect(connector).catch((error: unknown) => error);
  if (typeof token !== "string") {
    // Signed out on your machine: the Vercel step says how to sign in.
    if (isLocal(deps.env) && !deps.env.VERCEL_OIDC_TOKEN) return step("github", [todo(CONNECT), todo(INSTALL)]);
    // The connector is there, and its app is on nothing yet.
    if (token instanceof Error && token.name === "ConnectorInstallationRequiredError") {
      // On no repo at all, which is known, not a read that fell short.
      found.waiting = 0;
      return step("github", [done(CONNECT), todo(INSTALL)]);
    }
    if (taken(token)) return step("github", [attach(deps, connector, project), todo(INSTALL)]);
    return step("github", [todo(CONNECT, { commands: [createConnector(connector, project)] }), todo(INSTALL)]);
  }
  const tasks: Task[] = [done(CONNECT)];

  const api = (path: string, init: RequestInit = {}) =>
    deps.fetch(`https://api.github.com${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...init.headers },
      signal: AbortSignal.timeout(10_000),
    });
  const read: [Installed, string | null] | Error = await Promise.all([
    installed(api),
    api("/graphql", { method: "POST", body: JSON.stringify({ query: "query { viewer { login } }" }) })
      .then(async (response) => ((await response.json()) as { data?: { viewer?: { login?: string } } }).data?.viewer?.login ?? null)
      .catch(() => null),
  ]).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  if (read instanceof Error) return step("github", [...tasks, todo("Couldn't list the app's repos", { hint: message(read) })]);

  const [{ total_count, repositories }, viewer] = read;
  const app = viewer?.replace(/\[bot\]$/, "") ?? null;
  // Where GitHub asks which repos the app is on.
  found.install = app ? `https://github.com/apps/${app}/installations/new` : null;
  const install = found.install ? { link: { href: found.install, label: "Configure the app" } } : {};
  if (total_count === 0) {
    found.waiting = 0;
    return step("github", [...tasks, todo(INSTALL, install)]);
  }
  // What the factory itself opened, in the repos the board brings in: asked now, beside the rest of
  // the step, and waited for with whatever the step returns.
  const counting = app ? pullsBy(api, app, Object.keys(deps.synced.repoChannels)).catch(() => null) : Promise.resolve(null);
  const counted = async (result: Step): Promise<Step> => {
    found.pulls = await counting;
    return result;
  };
  // Installed but in no channel: the board drops their PRs and issues (matched as GitHub writes them).
  // The step says how many. Which ones is for the page to suggest when someone onboards one: it
  // shows them to whoever can open the deployment, and the checks get here only once that's the team.
  const mapped = deps.synced.repoChannels;
  const unlisted = repositories.filter((repo) => !(repo.full_name in mapped));
  found.unmapped = unlisted.map((repo) => repo.full_name).sort((a, b) => a.localeCompare(b));
  const off = total_count > repositories.length ? [] : unlisted;
  found.waiting = total_count > repositories.length ? null : off.length;
  const several = off.length > 1;
  const unmapped = `${off.length} ${several ? "repos" : "repo"} with the app ${several ? "aren't" : "isn't"} on the board yet.`;
  // The link opens where the map of repos starts.
  const map = sourceLink(deps, CHANNELS_FILE, several ? "Add them" : "Add it", (lines) => lines.findIndex((line) => line.startsWith("export const repoChannels")));
  tasks.push(done(INSTALL, off.length ? { hint: unmapped, ...map } : {}));
  if (!own) return counted(step("github", tasks));

  const WHY = "So the agent can change its own code.";
  const repo = repositories.find((candidate) => candidate.full_name.toLowerCase() === own.toLowerCase());
  // GitHub listed a first page only, and this repo isn't on it.
  if (!repo && total_count > repositories.length) return counted(step("github", [...tasks, todo(`Check that the app is on ${named(own)}`, { hint: WHY, ...install })]));
  if (!repo) return counted(step("github", [...tasks, todo(`Install the app on ${named(own)}`, { hint: WHY, ...install })]));
  // GitHub lists an app's repos with every permission false, so ask for what the agent's turns ask
  // for (agent/lib/credentials.ts): a token for this repo alone, here one that can write to it, which
  // GitHub only issues when the app may.
  const writable = await deps.connect(connector, githubScope([repo.full_name], ["contents:write"])!).catch((error: unknown) => error);
  if (typeof writable !== "string") return counted(step("github", [...tasks, todo(write(own), { hint: WHY, ...install })]));
  return counted(step("github", [...tasks, done(write(own))]));
}

/** The mirror the checks go by for a channel: the one that runs, else the newest one waiting to be accepted, else one that stopped. */
export const mirrorIn = (mirrors: Mirror[], channel: string): Mirror | null => {
  const of = (state: Mirror["state"]) => mirrors.filter((mirror) => mirror.channel === channel && mirror.state === state).at(-1);
  return of("active") ?? of("pending") ?? of("paused") ?? null;
};

/**
 * Where the factory updates itself, mirrored in a Slack channel: a sync the board runs itself,
 * through Vercel's Slack app, so there's no connector to create and nothing to deploy. Someone asks
 * for it, on the page or from a terminal, and someone in the Slack channel accepts it there.
 */
async function slackStep(deps: Deps, project: Project, found: Found): Promise<Step> {
  const rsi = `${deps.synced.home}/rsi`;
  const MIRROR = `Mirror ${named(rsi)} in a Slack channel`;
  const ACCEPT = (slack?: string) => (slack ? `Accept it in ${named(slack)}` : "Accept it there");
  const WHY = "Where the factory updates itself.";
  // Named as the channel is, #factory-rsi for a factory named factory, unless it's asked for again.
  const offer = (slack = slackFor(rsi)): Offer => ({ channel: rsi, slack, commands: mirrorCommands(project?.team, deps.synced.board, rsi, slack) });
  // The Vercel step says how to open the board: nothing to ask it until then.
  if (!found.me) return step("slack", [todo(MIRROR, { hint: WHY }), todo(ACCEPT())], true);
  const read: Mirror[] | Error = await deps.syncs().catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  if (read instanceof Error) return step("slack", [todo("Couldn't read what the board mirrors in Slack", { hint: message(read) })], true);
  found.mirrors = read;
  const mirror = mirrorIn(read, rsi);
  if (!mirror) return step("slack", [todo(MIRROR, { hint: `${WHY} Vercel's Slack app has to be in the channel.`, mirror: offer() }), todo(ACCEPT())], true);
  if (mirror.state === "active") return step("slack", [done(MIRROR), done(ACCEPT(mirror.slack))], true);
  // Nothing syncs until someone in the Slack channel says yes: its content is its members' to share.
  if (mirror.state === "pending") {
    return step("slack", [done(MIRROR), todo(ACCEPT(mirror.slack), { hint: "Someone in the channel pastes this there.", commands: [`/vercel board sync accept ${mirror.id}`] })], true);
  }
  // It ran, and stopped: the board says why. Asked for again, it's put to the channel again.
  return step("slack", [todo(MIRROR, { hint: mirror.reason ?? `Its mirror in ${mirror.slack} stopped.`, mirror: offer(mirror.slack) }), todo(ACCEPT(mirror.slack))], true);
}

/** The Slack channel a board channel is mirrored in, as people write it, while its mirror runs. One the board kept no name for has none to say. */
export const mirrorOf = (mirrors: Mirror[], channel: string): string | null => {
  const mirror = mirrorIn(mirrors, channel);
  return mirror?.state === "active" && mirror.slack.startsWith("#") ? mirror.slack : null;
};

/** A repo the factory works on, and where it shows: its board channel, and the Slack channel that mirrors it, when one does. */
export type Listed = { repo: string; channel: string; slack: string | null };

/** The repos the board brings in, in the map's order, each with where it shows. */
export const reposOf = (repoChannels: Record<string, string>, mirrors: Mirror[]): Listed[] =>
  Object.entries(repoChannels).map(([repo, channel]) => ({ repo, channel, slack: mirrorOf(mirrors, channel) }));

/**
 * Whether the GitHub app is on a repo no channel brings in yet, as far as the checks read: its name
 * as GitHub writes it, `false` when they read every repo the app is on and it isn't one, and `null`
 * when they couldn't tell (no connector, GitHub didn't answer, or more repos than one check reads).
 */
export function hasApp(repo: string, { unmapped, waiting }: Pick<Found, "unmapped" | "waiting">): string | false | null {
  const name = unmapped.find((candidate) => candidate.toLowerCase() === repo.toLowerCase());
  return name ?? (waiting === null ? null : false);
}

/** What the agent is told about one repo it asked about: where it shows when it's onboarded, or whether the GitHub app is on it, as far as the checks could tell. */
export type Asked = ({ onboarded: true } & Listed) | { repo: string; onboarded: false; app: boolean | null };

/**
 * What the agent's setup_steps tool reads: the page's steps with their tasks, and how many repos
 * the factory works on and how many more its GitHub app is on. With `repo`, also where that one
 * shows, or whether the app is on it, which the agent can't tell from a thread, where its GitHub
 * access covers only what's onboarded. One repo at a time and never a list of names: the agent
 * answers people who aren't on the team, from GitHub and Slack, and a thread about one repo has no
 * business with the others' names.
 */
export function stepsView({ steps, found }: Extract<Setup, { open: false }>, { repoChannels }: Pick<Synced, "repoChannels">, repo: string | null = null) {
  const onboarded = reposOf(repoChannels, found.mirrors);
  const about = (name: string): Asked => {
    const listed = onboarded.find((entry) => entry.repo.toLowerCase() === name.toLowerCase());
    if (listed) return { onboarded: true, ...listed };
    const app = hasApp(name, found);
    return { repo: typeof app === "string" ? app : name, onboarded: false, app: app === null ? null : app !== false };
  };
  return {
    steps: steps.map((step) => ({ title: step.title, optional: step.optional ?? false, done: isDone(step), tasks: step.tasks })),
    repos: { onboarded: onboarded.length, waiting: found.waiting },
    ...(repo ? { asked: about(repo) } : {}),
  };
}

/**
 * `github` and `slack` are those steps: the first task needs the first one done, since it's a pull
 * request in the factory's own repo, and once the second is, the factory is asked things there.
 */
async function tryStep(deps: Deps, project: Project, found: Found, github: Promise<Step>, slack: Promise<Step>): Promise<Step> {
  const { me } = found;
  const FIRST = "Give it its first task";
  const REPLY = "Get a reply from the agent";
  // The Vercel step says how to open the board: nothing to try until then.
  if (!me) return step("try", [todo(FIRST), todo(REPLY)]);
  // The factory's channels: its own and the ones under it.
  const recent: MessageView[] | Error = await deps.messages({ channel: `${deps.synced.home}/`, limit: READ }).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
  if (recent instanceof Error) return step("try", [todo("Couldn't read the board", { hint: message(recent) }), todo(REPLY)]);
  found.recent = recent;
  // Something was asked of it once anything is in its channels: a person's message, an issue, or its
  // first task's thread, which it opens itself. Its reply is what it says in a thread, not that opening.
  const asked = recent.length > 0;
  const replied = recent.some((m) => m.re !== null && byAgent(m.by, me.principal));
  // The first task is a pull request in the factory's own repo, so it's offered once the app can write there.
  found.first = isDone(await github) ? firstTask(deps.source("README.md"), recent) : null;
  // Where the factory changes itself: its first task starts there, and people ask it things there.
  const rsi = `${deps.synced.home}/rsi`;
  // Its thread may be older than what one read brings: before offering it again, ask for it by its label.
  if (found.first === "offer") {
    const started = await deps.threads({ channel: rsi, label: [FIRST_TASK_LABEL], limit: 1 }).catch(() => []);
    found.first = firstTask(deps.source("README.md"), started) ?? "offer";
  }
  // In Slack once its channel is mirrored there: the Slack step reads the board's mirrors.
  await slack;
  const where = mirrorOf(found.mirrors, rsi) ?? rsi;
  const start: Help =
    found.first === "offer"
      ? { hint: `It makes the README yours. Or ask it anything in ${where}.`, action: { label: "Start", path: FIRST_TASK_PATH } }
      : // The page this is read on is the board: the channel is a link away, and nothing is opened from a terminal for it.
        { hint: `Ask it anything in ${where}.`, link: { href: channelPath(rsi), label: where === rsi ? "Open it" : `Open ${rsi}` } };
  return step("try", [asked ? done(FIRST) : todo(FIRST, start), replied ? done(REPLY) : todo(REPLY)]);
}

/** What the checks ask the board, as this deployment. */
export const boardDeps = (board: Board): Pick<Deps, "me" | "messages" | "threads" | "syncs"> => ({
  me: async () => {
    const { principal, can } = await board.me();
    return { principal, can };
  },
  // A board lists messages a channel at a time: a tree's are the newest of each of its channels'.
  messages: async ({ channel, limit }) => {
    const names = channel.endsWith("/") ? await channelsIn(board, channel) : [channel];
    const pages = await Promise.all(names.map((name) => board.channel(name).messages({ limit })));
    return pages
      .flatMap((page) => page.messages)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-limit);
  },
  threads: async (query) => (await board.threads(query)).threads.map((thread) => thread.message),
  // The syncs the board runs itself: the Slack ones are mirrors. A connector's events aren't.
  syncs: async () =>
    (await board.syncs()).flatMap(({ id, channel, source, slack, state, reason }): Mirror[] =>
      source === "slack" && slack ? [{ id, channel, slack: slack.name ? `#${slack.name}` : slack.channel, state, ...(reason ? { reason } : {}) }] : [],
    ),
});

/** The channels of a tree, `project-factory/`: `project-factory` and every one under it, page by page. */
async function channelsIn(board: Board, tree: string): Promise<string[]> {
  const root = tree.replace(/\/+$/, "");
  const names: string[] = [];
  let after: string | null = null;
  do {
    // The list goes by prefix, so it brings `project-factory-old` too: the tree is the root and what's under it.
    const page: ChannelsPage = await board.channels({ prefix: root, limit: 500, ...(after ? { after } : {}) });
    names.push(...page.channels.map((c) => c.path).filter((path) => path === root || path.startsWith(`${root}/`)));
    after = page.next;
  } while (after);
  return names;
}

/** The checks' real dependencies, loaded only when the launcher runs. */
export async function liveDeps(board: Pick<Deps, "me" | "messages" | "threads" | "syncs">, synced: Synced): Promise<Deps> {
  const [{ getVercelOidcToken }, { getToken }, { gateway }, { readFileSync }, { join }] = await Promise.all([
    import("@vercel/oidc"),
    import("@vercel/connect"),
    import("ai"),
    import("node:fs"),
    import("node:path"),
  ]);
  return {
    env: process.env,
    synced,
    fetch,
    oidc: () => getVercelOidcToken(),
    connect: (connector, scope) => getToken(connector, { subject: { type: "app" }, ...(scope ? { authorizationDetails: scope } : {}) }),
    credits: async () => Number((await gateway.getCredits()).balance),
    me: board.me,
    messages: board.messages,
    threads: board.threads,
    syncs: board.syncs,
    // next.config.ts keeps the files the launcher links to in every route's function.
    source: (file) => {
      try {
        return readFileSync(join(process.cwd(), file), "utf8");
      } catch {
        return undefined;
      }
    },
  };
}
