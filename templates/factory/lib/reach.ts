import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getVercelOidcToken, getVercelToken } from "@vercel/oidc";
import { closed, isLocal } from "./setup.ts";

// How this factory's page reaches the team's board. The page reads and writes as this deployment,
// whoever is looking at it, so it's served only while strangers are turned away, and its requests
// go on with the credential the factory's own handle finds.

type Env = Record<string, string | undefined>;

/** Whether each host turns strangers away, asked at most once a minute: a check that couldn't tell isn't kept. */
const hosts = new Map<string, { at: number; closed: Promise<boolean | Error> }>();
const MINUTE = 60_000;

/**
 * Whether `host` turns strangers away, or why that couldn't be told. Your machine's dev server is
 * yours. `fresh` asks again now, as the page does each time it loads: what it's told is what its
 * requests go by for the next minute.
 */
export function isClosed(host: string | null, fresh = false, env: Env = process.env): Promise<boolean | Error> {
  if (isLocal(env)) return Promise.resolve(true);
  if (!host) return Promise.resolve(new Error("no host to check"));
  const known = hosts.get(host);
  if (!fresh && known && Date.now() - known.at < MINUTE) return known.closed;
  const answer = closed(host, fetch);
  hosts.set(host, { at: Date.now(), closed: answer });
  void answer.then((result) => result instanceof Error && hosts.get(host)?.closed === answer && hosts.delete(host));
  return answer;
}

/** The team's default board's name in a path, whatever the board is named. */
const DEFAULT_BOARD = "General";

/** This factory's board's ID, once the board has said it. */
let ownId: string | null = null;

/**
 * Whether a board, as a request's path has it, is this factory's: by its name (`name`, or none for
 * the team's default board), or by its ID, which the factory's handle is asked for once.
 */
export async function isOwn(named: string, name: string | null, board: { discovery(): Promise<{ url: string }> }): Promise<boolean> {
  if (named.toLowerCase() === (name ?? DEFAULT_BOARD).toLowerCase()) return true;
  if (!named.startsWith("brd_")) return false;
  ownId ??= await board.discovery().then(
    ({ url }) => boardIn(url),
    () => null,
  );
  return ownId === named;
}

/** The ID of the board a board's own address is for (`…/boards/<id>`), or null when it doesn't read as one. */
export function boardIn(url: string): string | null {
  try {
    const id = /\/boards\/([^/]+)$/.exec(new URL(url).pathname)?.[1];
    return id ? decodeURIComponent(id) : null;
  } catch {
    return null;
  }
}

/**
 * Whether this deployment's own token is what goes: on Vercel, or on your machine once
 * `vercel env pull` wrote one. The page then acts as the project, whoever is looking at it. With
 * neither, on your machine, it acts as you: the login is yours.
 */
export const asDeployment = (env: Env = process.env) => env.VERCEL === "1" || !!env.VERCEL_OIDC_TOKEN;

/**
 * The credential the page's requests go on with, found as the factory's own handle finds one: this
 * deployment's OIDC token, or on your machine with none pulled, `BOARD_TOKEN` or your `vercel login`.
 */
export function credential(env: Env = process.env): Promise<string> {
  if (asDeployment(env)) return getVercelOidcToken();
  return env.BOARD_TOKEN ? Promise.resolve(env.BOARD_TOKEN) : getVercelToken();
}

/** The team a Vercel OIDC token belongs to, by its ID, or null when it doesn't read as one. */
export function teamOf(jwt: string): string | null {
  try {
    const { owner_id: team } = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString());
    return typeof team === "string" ? team : null;
  } catch {
    return null;
  }
}

/** The team of the nearest Vercel project link (`.vercel/project.json`), searching up from `from`. */
function linkedTeam(from: string): string | null {
  for (let directory = from; ; directory = dirname(directory)) {
    try {
      const { orgId } = JSON.parse(readFileSync(join(directory, ".vercel", "project.json"), "utf8")) as { orgId?: unknown };
      if (typeof orgId === "string") return orgId;
    } catch {}
    if (dirname(directory) === directory) return null;
  }
}

/**
 * The team whose board the page shows, found as the handle finds it: `VERCEL_ORG_ID`, the one this
 * deployment's token names, or the linked project's. Null when nothing says which.
 */
export async function team(env: Env = process.env): Promise<string | null> {
  if (env.VERCEL_ORG_ID) return env.VERCEL_ORG_ID;
  if (asDeployment(env)) {
    const owner = teamOf(await getVercelOidcToken().catch(() => ""));
    if (owner) return owner;
  }
  return linkedTeam(process.cwd());
}
