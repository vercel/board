"use client";

import { board } from "@vercel/board";
import type { ReactNode } from "react";
import { useState } from "react";
import { App } from "@/page/App";
import { Home } from "./home";

/** The page, on a handle for the team's board. */
function OnBoard({ team, name, shared }: { team: string; name: string | null; shared: boolean }): ReactNode {
  // Made once: the page starts on the first handle it's given.
  // The browser holds no credential: each request goes to this app's route, which adds the deployment's.
  const [handle] = useState(() => board({ team, ...(name ? { name } : {}), api: "/api/vercel" }));
  // A handle that's the deployment's is one every visitor shares: the page asks each who they post as.
  return <App team={handle} shared={shared} home={Home} />;
}

/** The factory's page. Where nothing says whose board it is yet, its home alone: the setup says what's missing. */
export default function InBrowser({ team, name, shared }: { team: string | null; name: string | null; shared: boolean }): ReactNode {
  if (team !== null) return <OnBoard team={team} name={name} shared={shared} />;
  return (
    <div className="shell">
      <main className="main">
        <Home lead={null} />
      </main>
    </div>
  );
}
