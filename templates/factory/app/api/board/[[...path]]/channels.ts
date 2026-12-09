import { ownRepo } from "../../../../lib/github.ts";
import { channel } from "../../../../lib/project.ts";
import type { ServiceName } from "../../../../agent/lib/services.ts";

// Which repos come into the board, and where. This is the file to edit, and the agent edits it
// when you ask it to onboard a repo. This factory's channels are all under one named for its
// Vercel project: channel("web") is project-factory/web for a project named factory. A channel
// shows in Slack once someone mirrors it there, from the factory's page: the board runs that
// itself, so no Slack channel is named here.

const own = ownRepo();

/** Each repo (`owner/name`, as GitHub writes it) and the board channel its PRs and issues come into: one per repo. */
export const repoChannels: Record<string, string> = {
  // This factory's own repo, in the channel where it changes itself: its own PRs and issues, and
  // talk about how it works.
  ...(own ? { [own]: channel("rsi") } : {}),
  // "acme/web": channel("web"),
};

/**
 * Each board channel and the services (agent/lib/services.ts) its threads reach, with the keys in
 * the Vercel project's env. A thread anywhere else reaches none. Every thread in the channel does,
 * a PR's or an issue's included: give a channel whose repo is public only what a stranger's issue
 * may use.
 */
export const serviceChannels: Record<string, readonly ServiceName[]> = {
  // [channel("web")]: ["stripe"],
};
