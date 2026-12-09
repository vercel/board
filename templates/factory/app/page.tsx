import { headers } from "next/headers";
import type { ReactNode } from "react";
import { boardName } from "@/app/api/board/[[...path]]/factory";
import { Protect } from "@/components/protect";
import { Workspace } from "@/components/workspace";
import { check } from "@/lib/launcher";
import { asDeployment, isClosed, team } from "@/lib/reach";

// Every path is the page's: it reads the address bar and finds its own way from there. `/` is the
// factory's home, and the rest is its team's board, which app/[...path] hands to this same page.
// The home is a route of its own, not the first match of an optional catch-all: deployed on
// Vercel, `/` under one answered a server error while every other path loaded.

// Every load checks that this deployment still turns strangers away.
export const dynamic = "force-dynamic";

export default async function Page(): Promise<ReactNode> {
  // The host this page is open on: a preview can be open while production is closed.
  const host = (await headers()).get("host");
  if ((await isClosed(host, true)) !== true) {
    const { result } = await check(host);
    if (result.open) return <Protect result={result} />;
  }
  // As the project, the page is one every visitor shares, and asks each who they post as. On your machine as you, it doesn't.
  return <Workspace team={await team()} name={boardName} shared={asDeployment()} />;
}
