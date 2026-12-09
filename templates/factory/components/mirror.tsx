"use client";

import type { ReactNode } from "react";
import { useContext, useEffect, useRef } from "react";
import * as board from "@/page/board";
import { Mirror } from "@/page/mirror";
import { Recheck } from "./action";

/**
 * The board as the page holds it, for a mirror the home draws. Once the board's mirrors change
 * (one asked for here, accepted in Slack, stopped), the home checks again, so what it says of them
 * is how they stand now.
 */
function useMirrored() {
  const state = board.useBoard();
  const recheck = useContext(Recheck);
  const stands = state.syncs === null ? null : state.syncs.map((sync) => `${sync.id}:${sync.state}`).join(" ");
  const last = useRef(stands);
  useEffect(() => {
    // Not for the first read, which the home's own check already has.
    if (last.current !== null && stands !== last.current) recheck();
    last.current = stands;
  }, [stands, recheck]);
  return state;
}

/**
 * A setup task's way to mirror a channel in Slack: the panel that channel's header opens, with the
 * Slack channel the task suggests already in its field.
 */
export function MirrorTask({ channel, slack }: { channel: string; slack: string }): ReactNode {
  return <Mirror channel={channel} state={useMirrored()} suggest={slack} label="Mirror in Slack" />;
}

/** Slack's mark at the end of a repo's row: where its channel's mirror stands, and the way to ask for one, before anything was posted there too. */
export function MirrorMark({ channel, slack }: { channel: string; slack: string }): ReactNode {
  return <Mirror channel={channel} state={useMirrored()} suggest={slack} />;
}
